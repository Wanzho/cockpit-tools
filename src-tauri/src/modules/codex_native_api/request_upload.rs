//! Give a large HTTP request time to make bounded local send progress.
//!
//! Body polling is not a remote acknowledgement or evidence about execution.
//! It changes only the opening timer, never retry/replay eligibility. Small
//! bodies retain their reusable reqwest bodies unchanged.
use std::{
    error::Error as _,
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::Duration,
};

use axum::http::{header, HeaderValue};
use hyper::body::{Body as HttpBody, Bytes, Frame, SizeHint};
use tokio::time::Instant;

use super::{connection_error::LARGE_REQUEST_BYTES, deadline::Deadline};

pub(super) const MIN_BYTES: usize = 8 * 1024 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;

// Allow one second per 2 MiB handed to the transport for large requests.
// A second encoding of the same request shares the high-water mark.
const MAX_SIZE_CREDIT: Duration = Duration::from_secs(90);

fn size_credit(total: u64, sent: u64) -> Duration {
    if total < LARGE_REQUEST_BYTES || sent <= CHUNK_BYTES as u64 {
        return Duration::ZERO;
    }
    Duration::from_millis(sent.min(total).saturating_mul(1000) / (2 * 1024 * 1024))
        .min(MAX_SIZE_CREDIT)
}

struct Credit {
    size: Duration,
    used: Duration,
    limit: Duration,
    base: Instant,
    hard: Instant,
}

impl Credit {
    fn deadline(&self) -> Instant {
        self.base
            .checked_add(self.used.max(self.size))
            .unwrap_or(self.hard)
            .min(self.hard)
    }
}

/// One attempt owns this budget, including a validated compression fallback.
/// The original total/overload deadline and outer network recovery fence win.
pub(super) struct Opening {
    base: Instant,
    credit: Arc<Mutex<Credit>>,
}

impl Opening {
    pub(super) fn new(base: Instant, total: Deadline, extra: Duration) -> Self {
        // Preserve deliberately short opening policies (including fast probes).
        let ceiling = if extra < Duration::from_secs(10) {
            extra
        } else {
            extra.max(MAX_SIZE_CREDIT)
        };
        let hard = total.cap(base.checked_add(ceiling).unwrap_or(base));
        Self {
            base: total.cap(base),
            credit: Arc::new(Mutex::new(Credit {
                size: Duration::ZERO,
                used: Duration::ZERO,
                limit: extra,
                base: total.cap(base),
                hard,
            })),
        }
    }

    pub(super) fn eligible(request: &reqwest::Request) -> bool {
        request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .is_some_and(|bytes| bytes.len() >= MIN_BYTES)
    }

    /// Preserve reqwest's protocol-proven H2 NACK recovery for wrapped bodies
    /// below the large-request cap. Reqwest cannot clone the wrapper itself.
    pub(super) async fn execute(
        &self,
        client: &reqwest::Client,
        mut request: reqwest::Request,
    ) -> Result<reqwest::Response, reqwest::Error> {
        if !Self::eligible(&request) {
            return client.execute(request).await;
        }
        // Large bodies use the outer recovery allowance for transport retries.
        if request
            .body()
            .and_then(reqwest::Body::as_bytes)
            .is_some_and(|bytes| bytes.len() as u64 >= LARGE_REQUEST_BYTES)
        {
            return client.execute(self.track(request)).await;
        }
        let original = request
            .try_clone()
            .expect("reusable large body before wrapping");
        let timeout = request.timeout().copied();
        let started = Instant::now();
        for retry in 0..=2 {
            if retry > 0 {
                // Reqwest's explicit timeout covers its internal retries and
                // the eventual response body. Do not renew it on this clone.
                *request.timeout_mut() =
                    timeout.map(|timeout| timeout.saturating_sub(started.elapsed()));
            }
            match client.execute(self.track(request)).await {
                Err(error) if retry < 2 && protocol_nack(&error) => {
                    request = original.try_clone().expect("unchanged reusable backup");
                }
                result => return result,
            }
        }
        unreachable!("the last send always returns")
    }

    pub(super) fn track(&self, mut request: reqwest::Request) -> reqwest::Request {
        let Some(bytes) = request.body().and_then(reqwest::Body::as_bytes) else {
            return request;
        };
        if bytes.len() < MIN_BYTES {
            return request;
        }
        let len = bytes.len() as u64;
        let body = request.body_mut().take().expect("in-memory request body");
        *request.body_mut() = Some(reqwest::Body::wrap(ProgressBody {
            inner: body,
            pending: Bytes::new(),
            total: len,
            remaining: len,
            previous_poll: None,
            credit: self.credit.clone(),
        }));
        // A streaming wrapper must not turn the original fixed-length request
        // into chunked encoding. Content-Encoding and the actual bytes stay put.
        request.headers_mut().remove(header::TRANSFER_ENCODING);
        request.headers_mut().insert(
            header::CONTENT_LENGTH,
            HeaderValue::from_str(&len.to_string()).expect("u64 content length"),
        );
        request
    }

    pub(super) async fn run_if<F: Future>(
        &self,
        eligible: bool,
        future: F,
    ) -> Result<F::Output, ()> {
        if eligible {
            self.run(future).await
        } else {
            // Keep the original timeout_at readiness semantics for bodies
            // that do not use the progress wrapper.
            super::deadline::timeout_at(self.base, future)
                .await
                .map_err(|_| ())
        }
    }

    fn deadline(&self) -> Instant {
        self.credit
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .deadline()
    }

    pub(super) async fn run<F: Future>(&self, future: F) -> Result<F::Output, ()> {
        let mut future = Box::pin(future);
        loop {
            let deadline = self.deadline();
            if Instant::now() >= deadline {
                return Err(());
            }
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline) => {
                    // Progress only extends this deadline. Recheck at the old
                    // deadline instead of waking the timer for every 64 KiB.
                    if Instant::now() >= self.deadline() {
                        return Err(());
                    }
                },
                result = &mut future => {
                    // A long synchronous poll cannot outrun the hard fence.
                    return if Instant::now() >= self.deadline() { Err(()) } else { Ok(result) };
                },
            }
        }
    }
}

fn protocol_nack(error: &reqwest::Error) -> bool {
    // Walk the typed source chain instead of hard-coding reqwest 0.12's
    // wrapper depth. Still require an exact typed remote H2 protocol NACK
    // (REFUSED_STREAM or GOAWAY(NO_ERROR)); never infer safety from text,
    // timeouts, local resets, HTTP statuses, or partial body writes.
    let mut current = error.source();
    while let Some(cause) = current {
        if let Some(h2) = cause.downcast_ref::<h2::Error>() {
            return h2.is_remote()
                && ((h2.is_reset() && h2.reason() == Some(h2::Reason::REFUSED_STREAM))
                    || (h2.is_go_away() && h2.reason() == Some(h2::Reason::NO_ERROR)));
        }
        current = cause.source();
    }
    false
}

struct ProgressBody {
    inner: reqwest::Body,
    pending: Bytes,
    total: u64,
    remaining: u64,
    previous_poll: Option<Instant>,
    credit: Arc<Mutex<Credit>>,
}

impl ProgressBody {
    fn data(&mut self) -> Frame<Bytes> {
        let now = Instant::now();
        let bytes = self.pending.split_to(self.pending.len().min(CHUNK_BYTES));
        self.remaining = self.remaining.saturating_sub(bytes.len() as u64);
        {
            let mut credit = self.credit.lock().unwrap_or_else(|e| e.into_inner());
            // A late poll cannot revive an expired opening. Do not park the
            // body here: early response headers can legitimately precede the
            // last upload frame, after the opening future has already returned.
            if let Some(previous) = self
                .previous_poll
                .replace(now)
                .filter(|_| now < credit.deadline())
            {
                credit.size = credit
                    .size
                    .max(size_credit(self.total, self.total - self.remaining));
                credit.used = credit.used.saturating_add(now - previous).min(credit.limit);
            }
        }
        Frame::data(bytes)
    }
}

impl HttpBody for ProgressBody {
    type Data = Bytes;
    type Error = reqwest::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        if !self.pending.is_empty() {
            return Poll::Ready(Some(Ok(self.data())));
        }
        match Pin::new(&mut self.inner).poll_frame(cx) {
            Poll::Ready(Some(Ok(frame))) => match frame.into_data() {
                Ok(bytes) if !bytes.is_empty() => {
                    self.pending = bytes;
                    Poll::Ready(Some(Ok(self.data())))
                }
                Ok(bytes) => Poll::Ready(Some(Ok(Frame::data(bytes)))),
                Err(frame) => Poll::Ready(Some(Ok(frame))),
            },
            result => result,
        }
    }

    fn is_end_stream(&self) -> bool {
        self.pending.is_empty() && self.inner.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        SizeHint::with_exact(self.remaining)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    #[test]
    fn bounded_size_allowance() {
        assert_eq!(
            size_credit(LARGE_REQUEST_BYTES - 1, LARGE_REQUEST_BYTES - 1),
            Duration::ZERO
        );
        assert_eq!(
            size_credit(LARGE_REQUEST_BYTES, CHUNK_BYTES as u64),
            Duration::ZERO
        );
        assert_eq!(size_credit(94 << 20, 94 << 20), Duration::from_secs(47));
        assert_eq!(size_credit(512 << 20, 512 << 20), MAX_SIZE_CREDIT);
    }

    #[tokio::test]
    async fn large_body_progress_preserves_bytes_and_deadlines() {
        let base = Instant::now() + Duration::from_secs(10);
        let len = 94usize << 20;
        let original = Bytes::from(vec![7; len]);
        for (start, cap, expected) in [(base, 60, 47), (base, 12, 12), (Instant::now(), 60, 0)] {
            let opening = Opening::new(
                start,
                (start + Duration::from_secs(cap)).into(),
                Duration::from_secs(10),
            );
            for _ in 0..2 {
                let mut request = reqwest::Request::new(
                    reqwest::Method::POST,
                    "http://127.0.0.1/".parse().unwrap(),
                );

                *request.body_mut() = Some(original.clone().into());
                let mut tracked = opening.track(request);
                let mut offset = 0;
                while let Some(frame) = tracked.body_mut().as_mut().unwrap().frame().await {
                    let data = frame.unwrap().into_data().unwrap();
                    assert_eq!(data.as_ref(), &original[offset..offset + data.len()]);
                    offset += data.len();
                }
                assert_eq!(offset, len);
                assert_eq!(opening.deadline(), start + Duration::from_secs(expected));
            }
        }
    }

    #[tokio::test]
    async fn third_party_fixed_length_upload_earns_opening_credit() {
        let client = reqwest::Client::new();
        let base = Instant::now() + Duration::from_secs(10);
        let total = Deadline::after(Duration::from_secs(30));
        let opening = Opening::new(base, total, Duration::from_secs(10));
        let request = client
            .post("http://127.0.0.1/v1/chat/completions")
            .body(vec![0; MIN_BYTES])
            .build()
            .unwrap();
        assert!(Opening::eligible(&request));

        let mut tracked = opening.track(request);
        assert_eq!(
            tracked.headers()[header::CONTENT_LENGTH],
            MIN_BYTES.to_string().as_str()
        );
        let body = tracked.body_mut().as_mut().unwrap();
        assert!(body.as_bytes().is_none());
        assert_eq!(
            body.frame()
                .await
                .unwrap()
                .unwrap()
                .into_data()
                .unwrap()
                .len(),
            CHUNK_BYTES
        );
        assert_eq!(opening.deadline(), base);
        tokio::time::sleep(Duration::from_millis(1)).await;
        assert_eq!(
            body.frame()
                .await
                .unwrap()
                .unwrap()
                .into_data()
                .unwrap()
                .len(),
            CHUNK_BYTES
        );
        assert!(opening.deadline() > base);
    }
}
