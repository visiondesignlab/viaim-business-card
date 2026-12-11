import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const randomId = (length = 24) => randomBytes(length).toString('base64url');
export const digest = value => createHash('sha256').update(value).digest('hex');

export function openStore(path, key) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS cards (owner TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS oauth (
      state TEXT PRIMARY KEY, proof TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shares (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL, edition TEXT NOT NULL,
      salt TEXT NOT NULL, password_hash TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS shares_owner ON shares(owner);
    CREATE TABLE IF NOT EXISTS grants (
      token TEXT PRIMARY KEY, share TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attempts (
      key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL
    );
  `);

  if (!db.prepare('PRAGMA table_info(sessions)').all().some(column => column.name === 'feishu')) {
    db.exec('ALTER TABLE sessions ADD COLUMN feishu TEXT');
  }

  function encrypt(value, context) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
  }

  function decrypt(value, context) {
    const bytes = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(context));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
  }

  function onTimer() {
    const now = Date.now();
    for (const table of ['shares', 'sessions', 'grants', 'oauth', 'attempts']) {
      db.prepare('DELETE FROM ' + table + ' WHERE expires <= ?').run(now);
    }
  }
  onTimer();
  setInterval(onTimer, 30 * 60 * 1000).unref();

  return {
    card(owner) {
      const row = db.prepare('SELECT body FROM cards WHERE owner = ?').get(owner);
      return row && decrypt(row.body, 'card:' + owner);
    },
    saveCard(owner, value) {
      db.prepare(`INSERT INTO cards VALUES (?, ?) ON CONFLICT(owner)
        DO UPDATE SET body = excluded.body`).run(owner, encrypt(value, 'card:' + owner));
    },
    startSession(owner, expires, credentials) {
      const token = randomId(32);
      const hash = digest(token);
      db.prepare('INSERT INTO sessions (token, owner, expires, feishu) VALUES (?, ?, ?, ?)')
        .run(hash, owner, expires, credentials ? encrypt(credentials, 'session:' + hash) : null);
      return token;
    },
    session(token) {
      if (!token) return null;
      const hash = digest(token);
      const row = db.prepare('SELECT owner, feishu FROM sessions WHERE token = ? AND expires > ?')
        .get(hash, Date.now());
      return row ? {
        owner: row.owner, credentials: row.feishu ? decrypt(row.feishu, 'session:' + hash) : null
      } : null;
    },
    logout(token) {
      if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(digest(token));
    },
    clearSessions(owner) {
      db.prepare('DELETE FROM sessions WHERE owner = ?').run(owner);
      db.prepare('DELETE FROM shares WHERE owner = ?').run(owner);
    },
    createState(state, proof, verifier, expires) {
      db.prepare('INSERT INTO oauth VALUES (?, ?, ?, ?)').run(digest(state), digest(proof), verifier, expires);
    },
    consumeState(state, proof) {
      return db.prepare('DELETE FROM oauth WHERE state = ? AND proof = ? AND expires > ? RETURNING verifier')
        .get(digest(state), digest(proof), Date.now())?.verifier;
    },
    shares(owner) {
      return db.prepare("SELECT id, body, edition, expires, created, password_hash = '' AS public_access FROM shares WHERE owner = ? AND expires > ? ORDER BY created DESC")
        .all(owner, Date.now()).map(({ body, public_access, ...share }) => ({
          ...share, visibility: public_access ? 'public' : 'encrypted',
          accessCode: decrypt(body, 'share:' + share.id).accessCode
        }));
    },
    createShare({ id, owner, card, edition, salt, passwordHash, accessCode, created, expires }) {
      db.prepare('INSERT INTO shares VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, owner, encrypt({ ...card, accessCode }, 'share:' + id), edition, salt, passwordHash, created, expires);
    },
    share(id) {
      return db.prepare('SELECT * FROM shares WHERE id = ? AND expires > ?').get(id, Date.now());
    },
    shareCard(row) {
      const { accessCode, ...card } = decrypt(row.body, 'share:' + row.id);
      return card;
    },
    revoke(id, owner) {
      return db.prepare('DELETE FROM shares WHERE id = ? AND owner = ?').run(id, owner).changes > 0;
    },
    grant(id, expires) {
      const token = randomId(32);
      db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(digest(token), id, expires);
      return token;
    },
    hasGrant(id, token) {
      return Boolean(token && db.prepare('SELECT 1 FROM grants WHERE token = ? AND share = ? AND expires > ?')
        .get(digest(token), id, Date.now()));
    },
    hit(keyName, duration) {
      const now = Date.now();
      return db.prepare(`INSERT INTO attempts VALUES (?, 1, ?)
        ON CONFLICT(key) DO UPDATE SET
          count = CASE WHEN expires <= ? THEN 1 ELSE count + 1 END,
          expires = CASE WHEN expires <= ? THEN excluded.expires ELSE expires END
        RETURNING count`).get(digest(keyName), now + duration, now, now).count;
    }
  };
}
