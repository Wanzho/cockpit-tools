use super::{evict_hot_cache, MAX_CACHE_BYTES, MAX_CHECKPOINTS};
use rusqlite::{params, Connection, Transaction};

fn database() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(
        "CREATE TABLE native_rebuild_checkpoints_v1(
           caller TEXT NOT NULL, response TEXT NOT NULL, thread TEXT NOT NULL,
           bytes INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(caller,response));",
    )
    .unwrap();
    db
}

fn put(tx: &Transaction<'_>, caller: &str, thread: &str, n: i64, bytes: i64) {
    // Simulate simultaneous writes, with response IDs in reverse order.
    tx.execute(
        "INSERT INTO native_rebuild_checkpoints_v1 VALUES (?1,?2,?3,?4,1)",
        params![caller, format!("resp-{:06}", 10000 - n), thread, bytes],
    )
    .unwrap();
    evict_hot_cache(tx).unwrap();
}

fn retained(tx: &Transaction<'_>) -> Vec<i64> {
    let mut stmt = tx.prepare(
        "SELECT CAST(substr(response,6) AS INTEGER) FROM native_rebuild_checkpoints_v1 ORDER BY rowid",
    ).unwrap();
    let result = stmt
        .query_map([], |r| r.get::<_, i64>(0))
        .unwrap()
        .map(|n| 10000 - n.unwrap())
        .collect();
    result
}

#[test]
fn busy_thread_cannot_evict_another_callers_only_checkpoint() {
    let mut db = database();
    let tx = db.transaction().unwrap();
    put(&tx, "one", "same", 0, 1);
    for n in 1..=MAX_CHECKPOINTS {
        put(&tx, "two", "same", n, 1);
    }
    let mut expected = vec![0];
    expected.extend(2..=MAX_CHECKPOINTS);
    assert_eq!(retained(&tx), expected);
}

#[test]
fn byte_pressure_evicts_older_duplicates_before_other_threads() {
    let mut db = database();
    let tx = db.transaction().unwrap();
    let size = MAX_CACHE_BYTES / 8;
    put(&tx, "user", "quiet", 0, size);
    for n in 1..=8 {
        put(&tx, "user", "busy", n, size);
    }
    assert_eq!(retained(&tx), vec![0, 2, 3, 4, 5, 6, 7, 8]);
    put(&tx, "user", "busy", 9, 1);
    assert_eq!(retained(&tx), vec![0, 3, 4, 5, 6, 7, 8, 9]);
}

#[test]
fn even_latest_checkpoints_must_respect_hard_limits() {
    let mut db = database();
    let tx = db.transaction().unwrap();
    for n in 0..=8 {
        put(&tx, "user", &n.to_string(), n, MAX_CACHE_BYTES / 8);
    }
    assert_eq!(retained(&tx), (1..=8).collect::<Vec<_>>());
}

#[test]
fn count_limit_and_transaction_rollback_are_preserved() {
    let mut db = database();
    let tx = db.transaction().unwrap();
    for n in 0..MAX_CHECKPOINTS {
        put(&tx, "one", &n.to_string(), n, 1);
    }
    tx.commit().unwrap();
    let tx = db.transaction().unwrap();
    put(&tx, "two", "new", MAX_CHECKPOINTS, 1);
    assert_eq!(retained(&tx), (1..=MAX_CHECKPOINTS).collect::<Vec<_>>());
    tx.rollback().unwrap();
    assert_eq!(
        retained(&db.transaction().unwrap()),
        (0..MAX_CHECKPOINTS).collect::<Vec<_>>()
    );
}

#[test]
fn mixed_stream_preserves_heads_while_they_fit_and_stays_bounded() {
    let mut db = database();
    let tx = db.transaction().unwrap();
    let mut heads = std::collections::BTreeMap::new();
    for n in 0..512 {
        let thread = if n % 5 == 0 { (n / 5) % 11 } else { 0 };
        let caller = if n % 7 == 0 { "a" } else { "b" };
        // Transition from count pressure to byte pressure and back.
        let bytes = if (192..320).contains(&n) {
            1 + (n * 7919) % (MAX_CACHE_BYTES / 32)
        } else {
            1024
        };
        put(&tx, caller, &thread.to_string(), n, bytes);
        heads.insert((caller, thread), n);
        let kept = retained(&tx);
        assert!(heads.values().all(|id| kept.contains(id)));
        assert!(kept.len() <= MAX_CHECKPOINTS as usize);
        let size: i64 = tx
            .query_row(
                "SELECT SUM(bytes) FROM native_rebuild_checkpoints_v1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(size <= MAX_CACHE_BYTES);
    }
}
