/**
 * TutIn Server — Main Entry Point
 * 
 * Lightweight Express server that provides:
 * - REST API for all data operations (SQLite)
 * - Video streaming with range request support
 * - Native filesystem access (no browser permission needed)
 * 
 * The React web app talks to this server via fetch().
 * The server is required — the React app cannot function without it.
 */
import express from 'express'
import cors from 'cors'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { initDatabase, closeDatabase, getDb, getDataDir, getAll, getOne, run, transaction, saveDatabase } from './database.js'
import { streamVideo, setAllowedRoots, addAllowedRoot } from './services/videoStreamer.js'
import { repairPaths } from './services/pathRepair.js'
import { parseMp4Duration } from './utils/mp4Parser.js'
import { relocateAndCleanModelsDir } from './utils/modelManager.js'
import coursesRouter, { recalculateCourseProgress } from './routes/courses.js'
import modulesRouter from './routes/modules.js'
import videosRouter from './routes/videos.js'
import notesRouter from './routes/notes.js'
import analyticsRouter from './routes/analytics.js'
import instructorsRouter from './routes/instructors.js'
import roadmapsRouter from './routes/roadmaps.js'
import settingsRouter from './routes/settings.js'
import transcriptsRouter from './routes/transcripts.js'
import dubbingRouter from './routes/dubbing.js'
import summariesRouter from './routes/summaries.js'
import searchRouter from './routes/search.js'
import dataRouter from './routes/data.js'
import fsRouter from './routes/filesystem.js'
import youtubeRouter from './routes/youtube.js'
import canvasRouter from './routes/canvas.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const DEFAULT_PORT = 9474

// ============================================
// MIDDLEWARE
// ============================================

function isAllowedLanHostname(rawHostname) {
    const hostname = String(rawHostname || '').toLowerCase().replace(/^\[|\]$/g, '')
    if (!hostname) return false
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
        return true
    }
    if (hostname.endsWith('.local')) {
        return true
    }

    const parts = hostname.split('.')
    if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
        return false
    }
    const octets = parts.map(Number)
    if (octets.some((n) => n < 0 || n > 255)) {
        return false
    }
    const [a, b] = octets
    return (
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
    )
}

function isAllowedCorsOrigin(origin) {
    try {
        const parsed = new URL(origin)
        if (parsed.protocol === 'chrome-extension:') {
            return true
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false
        }
        return isAllowedLanHostname(parsed.hostname)
    } catch {
        return false
    }
}

// CORS — allow local and private-LAN dev/client origins strictly by parsed hostname
app.use(cors({
    origin: (origin, callback) => {
        // Allow requests with no origin (same-origin GET, curl, etc.)
        if (!origin) return callback(null, true)
        if (isAllowedCorsOrigin(origin)) {
            return callback(null, true)
        }
        callback(new Error('CORS not allowed'), false)
    },
    credentials: true,
}))

app.use((err, req, res, next) => {
    if (err?.message === 'CORS not allowed') {
        return res.status(403).json({ error: 'CORS not allowed' })
    }
    return next(err)
})

// Parse JSON bodies (generous limit for base64 images)
app.use(express.json({ limit: '50mb' }))

// ============================================
// HEALTH CHECK
// ============================================

app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        version: '9.0.0-beta',
        channel: 'beta',
        port: server?.address()?.port || DEFAULT_PORT,
        dataDir: getDataDir(),
        uptime: Math.floor(process.uptime()),
    })
})

// ============================================
// VIDEO STREAMING
// ============================================

app.get('/video/*filePath', streamVideo)

// ============================================
// MOUNT ROUTES
// ============================================

app.use('/api/courses', coursesRouter)
app.use('/api/modules', modulesRouter)
app.use('/api/videos', videosRouter)
app.use('/api/notes', notesRouter)
app.use('/api/analytics', analyticsRouter)
app.use('/api/instructors', instructorsRouter)
app.use('/api/roadmaps', roadmapsRouter)
app.use('/api/settings', settingsRouter)
app.use('/api/transcripts', transcriptsRouter)
app.use('/api/dub', dubbingRouter)
app.use('/api/summaries', summariesRouter)
app.use('/api/search', searchRouter)
app.use('/api/data', dataRouter)
app.use('/api/fs', fsRouter)
app.use('/api/youtube', youtubeRouter)
app.use('/api/canvas', canvasRouter)

// ============================================
// STATIC FILE SERVING (PRODUCTION)
// ============================================

if (process.env.NODE_ENV === 'production') {
    const distPath = path.join(__dirname, '../client/dist')
    if (fs.existsSync(distPath)) {
        app.use(express.static(distPath))
        app.use((req, res, next) => {
            if (req.method === 'GET' && !req.path.startsWith('/api/') && !req.path.startsWith('/video/')) {
                res.sendFile(path.join(distPath, 'index.html'))
            } else {
                next()
            }
        })
    } else {
        console.warn('\n[Warning] Production mode enabled but client/dist/ folder not found. Please run "npm run build".\n')
    }
}
// ============================================
// STARTUP
// ============================================

let server

async function start() {
    // Initialize database (async because sql.js loads WASM)
    await initDatabase()

    // Relocate any previously downloaded AI models into the canonical directory layout
    relocateAndCleanModelsDir()

    // Load allowed roots from settings
    loadAllowedRoots()

    // Repair missing file paths (for courses missing filesystem paths)
    try {
        repairPaths()
    } catch (err) {
        console.error('[PathRepair] Error:', err.message)
    }

    // Find available port and start
    const port = await findAvailablePort(DEFAULT_PORT)

    server = app.listen(port, '127.0.0.1', () => {
        console.log('')
        console.log('  ╔══════════════════════════════════════════╗')
        console.log('  ║                                          ║')
        console.log(`  ║   🎓 TutIn Server v9.0 Beta              ║`)
        console.log(`  ║   http://127.0.0.1:${port}                 ║`)
        console.log('  ║                                          ║')
        console.log(`  ║   Data: ${getDataDir()}`)
        console.log('  ║                                          ║')
        console.log('  ╚══════════════════════════════════════════╝')
        console.log('')
    })

    // Background job: Scan videos periodically and fix missing/invalid durations silently
    setInterval(async () => {
        try {
            const videos = getAll('SELECT id, file_path, duration, course_id FROM videos WHERE (duration < 1 OR duration > 36000) AND file_path IS NOT NULL')
            if (videos.length === 0) return

            let updated = 0
            const coursesToRecalc = new Set()

            for (const video of videos) {
                if (!video.file_path || !fs.existsSync(video.file_path)) continue
                try {
                    const duration = await parseMp4Duration(video.file_path)
                    if (duration >= 1 && duration <= 36000) {
                        run('UPDATE videos SET duration = ? WHERE id = ?', [Math.floor(duration), video.id])
                        coursesToRecalc.add(video.course_id)
                        updated++
                    }
                } catch (e) { }
            }

            for (const courseId of coursesToRecalc) {
                recalculateCourseProgress(courseId)
            }

            if (updated > 0) {
                saveDatabase()
                console.log(`[BackgroundJob] Silently fixed ${updated} video durations.`)
            }
        } catch (err) {
            console.error('[BackgroundJob] Error fixing durations:', err.message)
        }
    }, 60 * 60 * 1000) // Run every 1 hour
}

function loadAllowedRoots() {
    try {
        const row = getOne('SELECT value FROM settings WHERE key = ?', ['root_folder_path'])
        if (row?.value) {
            const rootPath = JSON.parse(row.value)
            setAllowedRoots([rootPath])
        }

        // Also allow parent dirs of all known course folders
        const courses = getAll('SELECT DISTINCT folder_path FROM courses WHERE folder_path IS NOT NULL')
        for (const course of courses) {
            if (course.folder_path) {
                addAllowedRoot(path.dirname(course.folder_path))
                addAllowedRoot(course.folder_path)
            }
        }
    } catch {
        // Settings table might be empty on first run
    }
}

function findAvailablePort(startPort) {
    return new Promise((resolve, reject) => {
        const testServer = app.listen(startPort, '127.0.0.1')
        testServer.on('listening', () => {
            testServer.close(() => resolve(startPort))
        })
        testServer.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                resolve(findAvailablePort(startPort + 1))
            } else {
                reject(err)
            }
        })
    })
}

// Graceful shutdown
function shutdown() {
    console.log('\n[Server] Shutting down...')
    closeDatabase()
    server?.close()
    process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

start().catch(err => {
    console.error('Failed to start server:', err)
    process.exit(1)
})
