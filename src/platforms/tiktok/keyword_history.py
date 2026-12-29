"""Account-run facts and per-video evidence for TikTok keyword warmup."""
from datetime import datetime
from uuid import uuid4


class KeywordHistory:
    def __init__(self, conn, profile, source):
        self.conn = conn
        self.run_id = uuid4().hex
        self.word = None
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS keyword_runs (
                run_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, group_id TEXT NOT NULL,
                group_name TEXT NOT NULL, source TEXT NOT NULL, started_at TEXT NOT NULL,
                ended_at TEXT, status TEXT NOT NULL, reason TEXT);
            CREATE INDEX IF NOT EXISTS keyword_runs_time ON keyword_runs(started_at, account_id);
            CREATE TABLE IF NOT EXISTS keyword_words (
                run_id TEXT NOT NULL, keyword TEXT NOT NULL, reason TEXT,
                videos INTEGER NOT NULL DEFAULT 0, duplicates INTEGER NOT NULL DEFAULT 0,
                likes INTEGER NOT NULL DEFAULT 0, follows INTEGER NOT NULL DEFAULT 0,
                comments INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(run_id, keyword));
            CREATE TABLE IF NOT EXISTS keyword_videos (
                id INTEGER PRIMARY KEY, run_id TEXT NOT NULL, keyword TEXT NOT NULL,
                video_id TEXT NOT NULL, ts TEXT NOT NULL, reason TEXT NOT NULL,
                like_result TEXT, follow_result TEXT, comment_result TEXT);
            CREATE INDEX IF NOT EXISTS keyword_video_run ON keyword_videos(run_id, keyword);
            CREATE INDEX IF NOT EXISTS keyword_video_ts ON keyword_videos(ts);
        """)
        with conn:
            conn.execute("""INSERT INTO keyword_runs
                (run_id, account_id, group_id, group_name, source, started_at, status)
                VALUES (?, ?, ?, ?, ?, ?, 'running')""",
                         (self.run_id, profile["account_id"], profile["group_id"],
                          profile["group_name"], source, datetime.now().isoformat()))

    def begin_word(self, word):
        self.word = word
        with self.conn:
            self.conn.execute("INSERT INTO keyword_words(run_id, keyword) VALUES (?,?)", (self.run_id, word))

    def end_word(self, reason):
        with self.conn:
            self.conn.execute("UPDATE keyword_words SET reason=? WHERE run_id=? AND keyword=?",
                              (reason, self.run_id, self.word))
        self.word = None

    def video(self, video_id, reason, actions=None):
        # Commit evidence and its counters together. Detail retention never changes totals.
        outcomes = [(actions or {}).get(key) for key in ("like", "follow", "comment")]
        with self.conn:
            self.conn.execute("""INSERT INTO keyword_videos
                (run_id, keyword, video_id, ts, reason, like_result, follow_result, comment_result)
                VALUES (?,?,?,?,?,?,?,?)""",
                              (self.run_id, self.word, video_id, datetime.now().isoformat(), reason, *outcomes))
            self.conn.execute("""UPDATE keyword_words SET videos=videos+?, duplicates=duplicates+?,
                likes=likes+?, follows=follows+?, comments=comments+? WHERE run_id=? AND keyword=?""",
                              (reason == "watched", reason == "duplicate",
                               *(value == "ok" for value in outcomes), self.run_id, self.word))

    def finish(self, result):
        status = result.get("status", "error")
        reason = result.get("end_reason") or ("session_skipped" if status == "skip" else "session_error")
        if self.word is not None:
            self.end_word(reason)
        with self.conn:
            self.conn.execute("""UPDATE keyword_runs SET status=?, reason=?, ended_at=?
                WHERE run_id=? AND ended_at IS NULL""",
                              (status, reason, datetime.now().isoformat(), self.run_id))
