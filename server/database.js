/**
 * TutIn Server — Database Layer
 * 
 * SQLite database using sql.js (pure JavaScript, no native deps).
 * Auto-saves to disk after write operations.
 * 
 * Data directory: %APPDATA%/TutIn/ (Windows) or ~/.config/TutIn/ (Linux/Mac)
 */

import initSqlJs from 'sql.js'
import path from 'path'
import fs from 'fs'
import os from 'os'

let db = null
let dbPath = null
let saveTimer = null

/**
 * Get the application data directory
 */
export function getDataDir() {
    if (process.env.TUTIN_DATA_DIR) {
        return path.resolve(process.env.TUTIN_DATA_DIR)
    }

    const platform = os.platform()
    let baseDir

    if (platform === 'win32') {
        baseDir = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    } else if (platform === 'darwin') {
        baseDir = path.join(os.homedir(), 'Library', 'Application Support')
    } else {
        baseDir = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
    }

    return path.join(baseDir, 'TutIn')
}

/**
 * Ensure all data directories exist
 */
function ensureDirectories() {
    const dataDir = getDataDir()
    const dirs = [
        dataDir,
        path.join(dataDir, 'transcripts'),
        path.join(dataDir, 'summaries'),
        path.join(dataDir, 'screenshots'),
        path.join(dataDir, 'backups', 'auto'),
        path.join(dataDir, 'backups', 'manual'),
    ]

    for (const dir of dirs) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true })
        }
    }

    return dataDir
}

/**
 * Write the in-memory database to disk asynchronously
 */
async function writeToDiskAsync() {
    if (!db || !dbPath) return
    const data = db.export()
    // sql.js resets connection PRAGMAs on db.export(); re-enable cascade deletes
    db.run('PRAGMA foreign_keys = ON')
    const buffer = Buffer.from(data)
    await fs.promises.writeFile(dbPath, buffer)
}

/**
 * Write the in-memory database to disk synchronously
 */
function writeToDiskSync() {
    if (!db || !dbPath) return
    const data = db.export()
    // sql.js resets connection PRAGMAs on db.export(); re-enable cascade deletes
    db.run('PRAGMA foreign_keys = ON')
    const buffer = Buffer.from(data)
    fs.writeFileSync(dbPath, buffer)
}

/**
 * Save database to disk (debounced, non-blocking)
 */
export function saveDatabase() {
    if (!db || !dbPath) return

    // Debounce: save after 500ms of no writes to batch disk flushes
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(async () => {
        try {
            await writeToDiskAsync()
        } catch (err) {
            console.error('[Database] Async save failed:', err.message)
        }
    }, 500)
}

/**
 * Force save database to disk immediately
 */
export function saveDatabaseSync() {
    if (!db || !dbPath) return
    if (saveTimer) clearTimeout(saveTimer)
    try {
        writeToDiskSync()
    } catch (err) {
        console.error('[Database] Save failed:', err.message)
    }
}

/**
 * Initialize the database and run migrations
 */
export async function initDatabase() {
    if (db) return db

    const dataDir = ensureDirectories()
    dbPath = path.join(dataDir, 'tutin.db')

    console.log(`[Database] Opening: ${dbPath}`)

    const SQL = await initSqlJs()

    // Load existing database or create new one
    if (fs.existsSync(dbPath)) {
        const fileBuffer = fs.readFileSync(dbPath)
        db = new SQL.Database(fileBuffer)
        console.log('[Database] Loaded existing database')
    } else {
        db = new SQL.Database()
        console.log('[Database] Created new database')
    }

    // Enable foreign keys
    db.run('PRAGMA foreign_keys = ON')

    // Run schema migration
    runMigrations()

    // Save after migration
    saveDatabaseSync()

    console.log('[Database] Ready')
    return db
}

/**
 * Get the database instance
 */
export function getDb() {
    if (!db) {
        throw new Error('Database not initialized. Call initDatabase() first.')
    }
    return db
}

/**
 * Close the database connection and save
 */
export function closeDatabase() {
    if (db) {
        saveDatabaseSync()
        db.close()
        db = null
        console.log('[Database] Closed')
    }
}

// ============================================
// HELPER FUNCTIONS
// ============================================

/**
 * Run a query that modifies data (INSERT, UPDATE, DELETE)
 * Auto-saves after write.
 */
export function run(sql, params = []) {
    db.run(sql, params)
    saveDatabase()
}

/**
 * Get a single row
 */
export function getOne(sql, params = []) {
    const stmt = db.prepare(sql)
    stmt.bind(params)
    let result = null
    if (stmt.step()) {
        result = stmt.getAsObject()
    }
    stmt.free()
    return result
}

/**
 * Get all rows
 */
export function getAll(sql, params = []) {
    const stmt = db.prepare(sql)
    stmt.bind(params)
    const results = []
    while (stmt.step()) {
        results.push(stmt.getAsObject())
    }
    stmt.free()
    return results
}

/**
 * Run multiple statements in a transaction
 */
export function transaction(fn) {
    db.run('BEGIN TRANSACTION')
    try {
        fn()
        db.run('COMMIT')
        saveDatabase()
    } catch (err) {
        db.run('ROLLBACK')
        throw err
    }
}

// ============================================
// MIGRATIONS
// ============================================

function runMigrations() {
    // Create migrations tracking table
    db.run(`
        CREATE TABLE IF NOT EXISTS _migrations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
    `)

    const applied = new Set(
        getAll('SELECT name FROM _migrations').map(r => r.name)
    )

    const migrations = [
        { name: '001_initial_schema', fn: migration001 },
        { name: '002_subtitles_dubbing_schema', fn: migration002 },
        { name: '003_canvas_whiteboard_schema', fn: migration003 },
        { name: '004_dubbed_tracks_schema', fn: migration004 },
        { name: '005_course_language', fn: migration005 },
        { name: '006_primary_transcript', fn: migration006 },
        { name: '007_canvas_v2_schema', fn: migration007 },
        { name: '008_cleanup_orphaned_video_nodes', fn: migration008 },
        { name: '009_vault_subtitles_folder_paths', fn: migration009 },
        { name: '010_notes_source_url', fn: migration010 },
        { name: '011_canvas_dismissed_edges', fn: migration011 },
    ]

    for (const migration of migrations) {
        if (!applied.has(migration.name)) {
            console.log(`[Database] Running migration: ${migration.name}`)
            migration.fn()
            run(
                'INSERT INTO _migrations (name, applied_at) VALUES (?, ?)',
                [migration.name, new Date().toISOString()]
            )
            console.log(`[Database] Migration complete: ${migration.name}`)
        }
    }
}

/**
 * Migration 001: Initial schema — all tables
 */
function migration001() {
    const statements = [
        // COURSES
        `CREATE TABLE courses (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            original_title TEXT,
            description TEXT DEFAULT '',
            instructor TEXT DEFAULT '',
            tags TEXT DEFAULT '[]',
            thumbnail_data TEXT,
            folder_path TEXT,
            source_type TEXT DEFAULT 'local',
            course_url TEXT,
            language TEXT DEFAULT 'en',
            date_added TEXT,
            date_modified TEXT,
            last_accessed TEXT,
            last_accessed_click_time TEXT,
            total_duration REAL DEFAULT 0,
            total_videos INTEGER DEFAULT 0,
            completed_videos INTEGER DEFAULT 0,
            completion_percentage REAL DEFAULT 0,
            custom_metadata TEXT DEFAULT '{}',
            "order" INTEGER
        )`,

        // MODULES
        `CREATE TABLE modules (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            parent_module_id TEXT,
            title TEXT NOT NULL,
            original_title TEXT,
            description TEXT DEFAULT '',
            thumbnail_data TEXT,
            folder_path TEXT,
            "order" INTEGER DEFAULT 0,
            total_duration REAL DEFAULT 0,
            total_videos INTEGER DEFAULT 0,
            completed_videos INTEGER DEFAULT 0,
            date_added TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
            FOREIGN KEY (parent_module_id) REFERENCES modules(id) ON DELETE SET NULL
        )`,
        `CREATE INDEX idx_modules_course ON modules(course_id)`,
        `CREATE INDEX idx_modules_parent ON modules(parent_module_id)`,

        // VIDEOS
        `CREATE TABLE videos (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            module_id TEXT NOT NULL,
            title TEXT NOT NULL,
            original_title TEXT,
            description TEXT DEFAULT '',
            file_name TEXT DEFAULT '',
            file_path TEXT,
            file_size INTEGER DEFAULT 0,
            duration REAL DEFAULT 0,
            thumbnail_data TEXT,
            "order" INTEGER DEFAULT 0,
            is_required INTEGER DEFAULT 1,
            is_completed INTEGER DEFAULT 0,
            is_favorite INTEGER DEFAULT 0,
            watch_progress REAL DEFAULT 0,
            last_watched_position REAL DEFAULT 0,
            last_watched_at TEXT,
            completed_at TEXT,
            watch_count INTEGER DEFAULT 0,
            tags TEXT DEFAULT '[]',
            bookmarks TEXT DEFAULT '[]',
            youtube_id TEXT,
            url TEXT,
            has_transcript INTEGER DEFAULT 0,
            has_summary INTEGER DEFAULT 0,
            transcript_generated_at TEXT,
            summary_generated_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
            FOREIGN KEY (module_id) REFERENCES modules(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX idx_videos_course ON videos(course_id)`,
        `CREATE INDEX idx_videos_module ON videos(module_id)`,
        `CREATE INDEX idx_videos_last_watched ON videos(last_watched_at)`,

        // NOTES
        `CREATE TABLE notes (
            id TEXT PRIMARY KEY,
            video_id TEXT NOT NULL,
            course_id TEXT NOT NULL,
            timestamp REAL DEFAULT 0,
            content TEXT DEFAULT '',
            images TEXT DEFAULT '[]',
            tags TEXT DEFAULT '[]',
            source_url TEXT,
            created_at TEXT,
            updated_at TEXT,
            FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX idx_notes_video ON notes(video_id)`,
        `CREATE INDEX idx_notes_course ON notes(course_id)`,

        // ANALYTICS
        `CREATE TABLE analytics (
            id TEXT PRIMARY KEY,
            date TEXT UNIQUE NOT NULL,
            watch_time_seconds REAL DEFAULT 0,
            videos_watched INTEGER DEFAULT 0,
            videos_completed INTEGER DEFAULT 0,
            courses_accessed TEXT DEFAULT '[]',
            sessions_count INTEGER DEFAULT 0
        )`,

        // WATCH SESSIONS
        `CREATE TABLE watch_sessions (
            id TEXT PRIMARY KEY,
            video_id TEXT NOT NULL,
            course_id TEXT NOT NULL,
            started_at TEXT NOT NULL,
            ended_at TEXT,
            duration_seconds REAL DEFAULT 0,
            start_position REAL DEFAULT 0,
            end_position REAL DEFAULT 0,
            FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX idx_sessions_video ON watch_sessions(video_id)`,
        `CREATE INDEX idx_sessions_date ON watch_sessions(started_at)`,

        // INSTRUCTORS
        `CREATE TABLE instructors (
            id TEXT PRIMARY KEY,
            name TEXT UNIQUE NOT NULL,
            display_name TEXT,
            avatar_data TEXT,
            updated_at TEXT
        )`,

        // ROADMAPS
        `CREATE TABLE roadmaps (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            nodes TEXT DEFAULT '[]',
            connections TEXT DEFAULT '[]',
            viewport TEXT DEFAULT '{}',
            is_active INTEGER DEFAULT 0,
            created_at TEXT,
            updated_at TEXT
        )`,

        // SETTINGS
        `CREATE TABLE settings (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at TEXT
        )`,

        // Note: Full-text search will use LIKE queries for now.
        // FTS5 requires a custom sql.js build.
    ]

    for (const sql of statements) {
        db.run(sql)
    }
}

/**
 * Migration 002: Subtitles and Dubbing Schema
 */
function migration002() {
    const statements = [
        // Add subtitle_sources column to videos (SQLite doesn't support IF NOT EXISTS for columns, so we try/catch)
        // We do this by checking if the column exists first using PRAGMA
        `
        CREATE TABLE IF NOT EXISTS dub_jobs (
            id TEXT PRIMARY KEY,
            video_id TEXT NOT NULL,
            language TEXT NOT NULL,
            status TEXT DEFAULT 'queued',
            step TEXT,
            progress INTEGER DEFAULT 0,
            audio_path TEXT,
            file_size INTEGER,
            error_message TEXT,
            created_at TEXT NOT NULL,
            completed_at TEXT,
            FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
        );
        `
    ]

    for (const stmt of statements) {
        db.run(stmt)
    }

    // Add subtitle_sources to videos if it doesn't exist
    const columns = getAll("PRAGMA table_info(videos)")
    const hasSubtitleSources = columns.some(col => col.name === 'subtitle_sources')
    if (!hasSubtitleSources) {
        db.run("ALTER TABLE videos ADD COLUMN subtitle_sources TEXT DEFAULT '[]'")
    }
}

/**
 * Migration 003: Course Canvas Whiteboard Schema
 */
function migration003() {
    const statements = [
        `CREATE TABLE IF NOT EXISTS canvas_nodes (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            note_id TEXT,
            type TEXT DEFAULT 'note',
            content TEXT DEFAULT '',
            title TEXT DEFAULT '',
            x REAL DEFAULT 0,
            y REAL DEFAULT 0,
            width REAL DEFAULT 280,
            height REAL DEFAULT 180,
            color TEXT DEFAULT '',
            parent_group_id TEXT,
            collapsed INTEGER DEFAULT 0,
            created_at TEXT,
            updated_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
            FOREIGN KEY (note_id) REFERENCES notes(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX IF NOT EXISTS idx_canvas_nodes_course ON canvas_nodes(course_id)`,
        `CREATE TABLE IF NOT EXISTS canvas_edges (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            from_node_id TEXT NOT NULL,
            to_node_id TEXT NOT NULL,
            created_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE,
            FOREIGN KEY (from_node_id) REFERENCES canvas_nodes(id) ON DELETE CASCADE,
            FOREIGN KEY (to_node_id) REFERENCES canvas_nodes(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX IF NOT EXISTS idx_canvas_edges_course ON canvas_edges(course_id)`,
        `CREATE TABLE IF NOT EXISTS canvas_viewports (
            course_id TEXT PRIMARY KEY,
            pan_x REAL DEFAULT 0,
            pan_y REAL DEFAULT 0,
            zoom REAL DEFAULT 1,
            updated_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`
    ]

    for (const stmt of statements) {
        db.run(stmt)
    }
}

/**
 * Migration 004: Dubbed Audio Tracks Schema
 */
function migration004() {
    const columns = getAll("PRAGMA table_info(videos)")
    const hasDubbedTracks = columns.some(col => col.name === 'dubbed_tracks')
    if (!hasDubbedTracks) {
        db.run("ALTER TABLE videos ADD COLUMN dubbed_tracks TEXT DEFAULT '[]'")
    }
}

/**
 * Migration 005: Course Spoken Language Schema
 */
function migration005() {
    const columns = getAll("PRAGMA table_info(courses)")
    const hasLanguage = columns.some(col => col.name === 'language')
    if (!hasLanguage) {
        db.run("ALTER TABLE courses ADD COLUMN language TEXT DEFAULT 'en'")
    }
}

/**
 * Migration 006: Primary Transcript
 */
function migration006() {
    const columns = getAll("PRAGMA table_info(videos)")
    const hasPrimaryTranscript = columns.some(col => col.name === 'primary_transcript')
    if (!hasPrimaryTranscript) {
        db.run("ALTER TABLE videos ADD COLUMN primary_transcript TEXT")
    }
}

/**
 * Migration 007: Canvas v2 Whiteboard Schema (Artboards, Rich Cards, Extended Edges, Ink Strokes)
 */
function migration007() {
    const ensureColumn = (table, colName, colDef) => {
        const cols = getAll(`PRAGMA table_info(${table})`)
        if (!cols.some(c => c.name === colName)) {
            db.run(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef}`)
        }
    }

    ensureColumn('canvas_nodes', 'origin_lesson_idx', 'INTEGER')
    ensureColumn('canvas_nodes', 'origin_video_id', 'TEXT')
    ensureColumn('canvas_nodes', 'timestamp', 'REAL')
    ensureColumn('canvas_nodes', 'membership_state', "TEXT DEFAULT 'canvas-only'")
    ensureColumn('canvas_nodes', 'is_canvas_only', 'INTEGER DEFAULT 1')
    ensureColumn('canvas_nodes', 'image_src', 'TEXT')
    ensureColumn('canvas_nodes', 'caption', 'TEXT')
    ensureColumn('canvas_nodes', 'accent_index', 'INTEGER')

    ensureColumn('canvas_edges', 'edge_kind', "TEXT DEFAULT 'manual'")
    ensureColumn('canvas_edges', 'from_side', 'TEXT')
    ensureColumn('canvas_edges', 'to_side', 'TEXT')
    ensureColumn('canvas_edges', 'style', "TEXT DEFAULT 'solid'")
    ensureColumn('canvas_edges', 'label', 'TEXT')
    ensureColumn('notes', 'source_url', 'TEXT')

    const statements = [
        `CREATE TABLE IF NOT EXISTS canvas_groups (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            type TEXT DEFAULT 'custom-artboard',
            lesson_idx INTEGER,
            video_id TEXT,
            title TEXT DEFAULT '',
            subtitle TEXT,
            x REAL DEFAULT 0,
            y REAL DEFAULT 0,
            width REAL DEFAULT 340,
            height REAL DEFAULT 240,
            tint_index INTEGER DEFAULT 0,
            layout_mode TEXT DEFAULT 'custom',
            collapsed INTEGER DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT,
            updated_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX IF NOT EXISTS idx_canvas_groups_course ON canvas_groups(course_id)`,
        `CREATE TABLE IF NOT EXISTS canvas_strokes (
            id TEXT PRIMARY KEY,
            course_id TEXT NOT NULL,
            tool TEXT DEFAULT 'pen',
            points TEXT DEFAULT '[]',
            color_token TEXT DEFAULT 'ink',
            size REAL DEFAULT 3,
            parent_group_id TEXT,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`,
        `CREATE INDEX IF NOT EXISTS idx_canvas_strokes_course ON canvas_strokes(course_id)`,
        `CREATE TABLE IF NOT EXISTS canvas_course_meta (
            course_id TEXT PRIMARY KEY,
            dismissed_note_ids TEXT DEFAULT '[]',
            dismissed_edge_ids TEXT DEFAULT '[]',
            last_sync_revision INTEGER DEFAULT 0,
            updated_at TEXT,
            FOREIGN KEY (course_id) REFERENCES courses(id) ON DELETE CASCADE
        )`
    ]

    for (const stmt of statements) {
        db.run(stmt)
    }
}

/**
 * Migration 008: Clean up orphaned video-note cards left by prior ON DELETE SET NULL FK
 */
function migration008() {
    db.run(`
        DELETE FROM canvas_nodes
        WHERE type = 'video-note'
          AND COALESCE(is_canvas_only, 0) = 0
          AND (note_id IS NULL OR note_id NOT IN (SELECT id FROM notes))
    `)
    db.run(`
        DELETE FROM canvas_edges
        WHERE from_node_id NOT IN (SELECT id FROM canvas_nodes)
           OR to_node_id NOT IN (SELECT id FROM canvas_nodes)
    `)
}

/**
 * Migration 009: Remap stored `.tutin/captions/` paths inside `videos.subtitle_sources` to `.tutin/subtitles/`
 */
function migration009() {
    const rows = getAll("SELECT id, subtitle_sources FROM videos WHERE subtitle_sources LIKE '%captions%'")
    for (const row of rows) {
        let parsed
        try {
            parsed = JSON.parse(row.subtitle_sources || '[]')
        } catch {
            continue
        }
        if (!Array.isArray(parsed)) continue
        let changed = false
        const updated = parsed.map((src) => {
            if (!src || typeof src !== 'object' || typeof src.filePath !== 'string') return src
            const nextPath = src.filePath.replace(/([/\\])\.tutin([/\\])captions([/\\]|$)/i, '$1.tutin$2subtitles$3')
            if (nextPath !== src.filePath) {
                changed = true
                return { ...src, filePath: nextPath }
            }
            return src
        })
        if (changed) {
            run('UPDATE videos SET subtitle_sources = ? WHERE id = ?', [JSON.stringify(updated), row.id])
        }
    }
}

/**
 * Migration 010: Ensure notes.source_url exists on existing databases
 */
function migration010() {
    const cols = getAll('PRAGMA table_info(notes)')
    if (!cols.some(c => c.name === 'source_url')) {
        db.run('ALTER TABLE notes ADD COLUMN source_url TEXT')
    }
}

/**
 * Migration 011: Ensure canvas_course_meta.dismissed_edge_ids exists on existing databases
 */
function migration011() {
    const cols = getAll('PRAGMA table_info(canvas_course_meta)')
    if (!cols.some(c => c.name === 'dismissed_edge_ids')) {
        db.run("ALTER TABLE canvas_course_meta ADD COLUMN dismissed_edge_ids TEXT DEFAULT '[]'")
    }
}
