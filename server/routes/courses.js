import express from 'express'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { getAll, getOne, run, transaction, getDataDir } from '../database.js'
import {
    loadFullVaultData,
    loadVaultCanvas,
    saveVaultMetadata,
    saveVaultCover,
    loadVaultCoverDataUrl,
    getScreenshotsDir,
    getDefaultOnlineCoursesRoot,
    resolveOnlineCoursesRoot,
    findUniqueCourseFolderPath,
    allocateOnlineCourseFolder,
    moveDirectorySafe
} from '../utils/courseAssets.js'
import { writeCanvasPayloadToDb, syncCourseCanvasToVault } from './canvas.js'
import { syncCourseNotesToVault } from './notes.js'

const router = express.Router()

function rewriteMediaUrlCourseId(value, targetCourseId) {
    if (typeof value !== 'string' || !value.includes('/api/notes/media/')) return value
    const safeCourseId = encodeURIComponent(targetCourseId)
    return value.replace(
        /\/api\/notes\/media\/[^/"'\s)]+\/([^/"'\s)]+)/g,
        `/api/notes/media/${safeCourseId}/$1`
    )
}

/**
 * Pick the most recent valid ISO timestamp from the candidate values.
 */
function pickLatestIsoTimestamp(...values) {
    let bestStr = null
    let bestMs = -Infinity
    for (const val of values) {
        if (typeof val !== 'string' || !val) continue
        const ms = Date.parse(val)
        if (!Number.isNaN(ms) && ms > bestMs) {
            bestMs = ms
            bestStr = val
        }
    }
    return bestStr
}

/**
 * Map a raw SQLite course row (snake_case) to a camelCase API response object.
 */
function mapCourseRow(course) {
    let thumbUrl = null
    const cacheBust = course.date_modified ? `?v=${encodeURIComponent(course.date_modified)}` : ''
    if (course.has_thumbnail !== undefined) {
        // Optimized bulk query
        if (course.is_base64_thumbnail) {
            thumbUrl = `/api/courses/${course.id}/thumbnail${cacheBust}`
        } else if (course.external_thumbnail) {
            thumbUrl = course.external_thumbnail
        }
    } else if (course.thumbnail_data) {
        // Single course query with full data
        if (course.thumbnail_data.startsWith('data:')) {
            thumbUrl = `/api/courses/${course.id}/thumbnail${cacheBust}`
        } else {
            thumbUrl = course.thumbnail_data
        }
    }

    const effectiveLastAccessed = pickLatestIsoTimestamp(
        course.last_accessed,
        course.last_accessed_click_time,
        course.latest_video_watched_at
    )

    return {
        id: course.id,
        title: course.title,
        originalTitle: course.original_title,
        description: course.description,
        instructor: course.instructor,
        tags: JSON.parse(course.tags || '[]'),
        thumbnailData: thumbUrl,
        folderPath: course.folder_path,
        sourceType: course.source_type,
        courseUrl: course.course_url,
        language: course.language || 'en',
        dateAdded: course.date_added,
        dateModified: course.date_modified,
        lastAccessed: effectiveLastAccessed,
        lastAccessedAt: effectiveLastAccessed,
        lastAccessedClickTime: course.last_accessed_click_time,
        totalDuration: course.total_duration,
        totalVideos: course.total_videos,
        completedVideos: course.completed_videos,
        completionPercentage: course.completion_percentage,
        customMetadata: JSON.parse(course.custom_metadata || '{}'),
        order: course.order
    }
}

// GET /api/courses
router.get('/', (req, res) => {
    try {
        let query = `
            SELECT id, title, original_title, description, instructor, tags, 
                   folder_path, source_type, course_url, language, 
                   date_added, date_modified, last_accessed, last_accessed_click_time, 
                   (SELECT MAX(v.last_watched_at) FROM videos v WHERE v.course_id = courses.id) AS latest_video_watched_at,
                   total_duration, total_videos, completed_videos, completion_percentage, 
                   custom_metadata, "order",
                   CASE WHEN thumbnail_data IS NOT NULL THEN 1 ELSE 0 END as has_thumbnail,
                   CASE WHEN thumbnail_data LIKE 'data:%' THEN 1 ELSE 0 END as is_base64_thumbnail,
                   CASE WHEN thumbnail_data NOT LIKE 'data:%' THEN thumbnail_data ELSE NULL END as external_thumbnail
            FROM courses
        `
        const params = []

        if (req.query.instructor) {
            // Need to handle WHERE properly since we multiline
            query += ' WHERE LOWER(instructor) = LOWER(?)'
            params.push(req.query.instructor.trim())
        }

        query += ' ORDER BY "order" ASC, last_accessed DESC'

        const courses = getAll(query, params)
        res.json(courses.map(mapCourseRow))
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

function getConfiguredOnlineCoursesRoot() {
    try {
        const directRow = getOne('SELECT value FROM settings WHERE key = ?', ['onlineCoursesFolder'])
        if (directRow?.value) {
            const parsed = JSON.parse(directRow.value)
            if (typeof parsed === 'string' && parsed.trim()) {
                return resolveOnlineCoursesRoot(parsed)
            }
        }
        const appRow = getOne('SELECT value FROM settings WHERE key = ?', ['appSettings'])
        if (appRow?.value) {
            const parsed = JSON.parse(appRow.value)
            if (parsed && typeof parsed.onlineCoursesFolder === 'string' && parsed.onlineCoursesFolder.trim()) {
                return resolveOnlineCoursesRoot(parsed.onlineCoursesFolder)
            }
        }
    } catch { /* ignore */ }
    return getDefaultOnlineCoursesRoot()
}

export function syncCourseVaultMetadata(courseId) {
    if (!courseId) return false
    try {
        const course = getOne('SELECT * FROM courses WHERE id = ?', [courseId])
        if (!course?.folder_path || !fs.existsSync(course.folder_path)) return false

        let tags = []
        try { tags = JSON.parse(course.tags || '[]') } catch { tags = [] }
        let customMetadata = {}
        try { customMetadata = JSON.parse(course.custom_metadata || '{}') } catch { customMetadata = {} }

        const sourceType = course.source_type || 'local'
        const coverFile = saveVaultCover(course.folder_path, course.thumbnail_data)
        const payload = {
            title: course.title,
            originalTitle: course.original_title || null,
            instructor: course.instructor || '',
            language: course.language || 'en',
            tags: Array.isArray(tags) ? tags : [],
            description: course.description || '',
            coverFile: coverFile || null,
            sourceType,
            courseUrl: course.course_url || null,
            updatedAt: new Date().toISOString()
        }

        if (sourceType !== 'local') {
            const modules = getAll(
                'SELECT id, parent_module_id, title, original_title, "order", total_duration, total_videos FROM modules WHERE course_id = ? ORDER BY "order" ASC',
                [courseId]
            ).map(m => ({
                id: m.id,
                parentModuleId: m.parent_module_id || null,
                title: m.title,
                originalTitle: m.original_title || null,
                order: m.order || 0,
                totalDuration: m.total_duration || 0,
                totalVideos: m.total_videos || 0
            }))

            const videos = getAll(
                'SELECT id, module_id, title, original_title, duration, "order", youtube_id, url, thumbnail_data, is_completed FROM videos WHERE course_id = ? ORDER BY "order" ASC',
                [courseId]
            ).map(v => ({
                id: v.id,
                moduleId: v.module_id || null,
                title: v.title,
                originalTitle: v.original_title || null,
                duration: v.duration || 0,
                order: v.order || 0,
                youtubeId: v.youtube_id || null,
                url: v.url || null,
                thumbnailData: v.thumbnail_data || null,
                isCompleted: Boolean(v.is_completed)
            }))

            payload.thumbnailData = coverFile ? null : (course.thumbnail_data || null)
            payload.totalDuration = course.total_duration || 0
            payload.totalVideos = course.total_videos || 0
            payload.completedVideos = course.completed_videos || 0
            payload.completionPercentage = course.completion_percentage || 0
            payload.customMetadata = customMetadata
            payload.curriculum = { modules, videos }
        }

        return saveVaultMetadata(course.folder_path, payload)
    } catch (err) {
        console.warn('[VaultMetadata] Failed to sync metadata:', err.message)
        return false
    }
}

function rewriteAssetPathPrefix(rawPath, oldRoot, newRoot) {
    if (typeof rawPath !== 'string' || !rawPath) return rawPath
    const rel = path.relative(path.resolve(oldRoot), path.resolve(rawPath))
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        return path.join(newRoot, rel)
    }
    return rawPath
}

// GET /api/courses/online-storage-info — MUST be before GET /:id
router.get('/online-storage-info', (req, res) => {
    try {
        const defaultRoot = getDefaultOnlineCoursesRoot()
        const configuredRoot = getConfiguredOnlineCoursesRoot()
        const isCustom = path.resolve(configuredRoot).toLowerCase() !== path.resolve(defaultRoot).toLowerCase()
        const onlineCourses = getAll(
            "SELECT id, folder_path FROM courses WHERE source_type IS NOT NULL AND source_type != 'local'"
        )
        const targetNorm = path.resolve(configuredRoot).toLowerCase()
        let relocatableCount = 0
        for (const c of onlineCourses) {
            if (!c.folder_path || !fs.existsSync(c.folder_path)) {
                relocatableCount++
                continue
            }
            const parentNorm = path.resolve(path.dirname(c.folder_path)).toLowerCase()
            if (parentNorm !== targetNorm) {
                relocatableCount++
            }
        }
        res.json({
            defaultRoot,
            configuredRoot: isCustom ? configuredRoot : '',
            effectiveRoot: configuredRoot,
            effectiveRootExists: fs.existsSync(configuredRoot),
            onlineCoursesCount: onlineCourses.length,
            relocatableCount
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// POST /api/courses/relocate-online-vaults — MUST be before /:id routes
router.post('/relocate-online-vaults', (req, res) => {
    try {
        const requestedRoot = typeof req.body?.targetRoot === 'string' ? req.body.targetRoot : ''
        const destRoot = resolveOnlineCoursesRoot(requestedRoot)
        fs.mkdirSync(destRoot, { recursive: true })

        const destNorm = path.resolve(destRoot).toLowerCase()
        const onlineCourses = getAll(
            "SELECT * FROM courses WHERE source_type IS NOT NULL AND source_type != 'local'"
        )

        let movedCount = 0
        let materializedCount = 0
        const failed = []

        for (const course of onlineCourses) {
            try {
                const oldFolder = course.folder_path
                if (oldFolder && fs.existsSync(oldFolder)) {
                    const parentNorm = path.resolve(path.dirname(oldFolder)).toLowerCase()
                    if (parentNorm === destNorm) {
                        syncCourseVaultMetadata(course.id)
                        continue
                    }

                    const baseName = path.basename(oldFolder) || course.title
                    const nextFolder = findUniqueCourseFolderPath(destRoot, baseName, oldFolder)
                    moveDirectorySafe(oldFolder, nextFolder)

                    transaction(() => {
                        run('UPDATE courses SET folder_path = ? WHERE id = ?', [nextFolder, course.id])
                        const vids = getAll(
                            'SELECT id, subtitle_sources, dubbed_tracks FROM videos WHERE course_id = ?',
                            [course.id]
                        )
                        for (const v of vids) {
                            let changed = false
                            let nextSubs = null
                            let nextDubs = null
                            try {
                                const subs = JSON.parse(v.subtitle_sources || '[]')
                                if (Array.isArray(subs) && subs.length > 0) {
                                    nextSubs = subs.map((s) => {
                                        if (!s?.filePath) return s
                                        const updated = rewriteAssetPathPrefix(s.filePath, oldFolder, nextFolder)
                                        if (updated !== s.filePath) changed = true
                                        return { ...s, filePath: updated }
                                    })
                                }
                            } catch { /* ignore */ }
                            try {
                                const dubs = JSON.parse(v.dubbed_tracks || '[]')
                                if (Array.isArray(dubs) && dubs.length > 0) {
                                    nextDubs = dubs.map((d) => {
                                        if (!d?.filePath) return d
                                        const updated = rewriteAssetPathPrefix(d.filePath, oldFolder, nextFolder)
                                        if (updated !== d.filePath) changed = true
                                        return { ...d, filePath: updated }
                                    })
                                }
                            } catch { /* ignore */ }
                            if (changed) {
                                run(
                                    'UPDATE videos SET subtitle_sources = ?, dubbed_tracks = ? WHERE id = ?',
                                    [
                                        nextSubs ? JSON.stringify(nextSubs) : v.subtitle_sources,
                                        nextDubs ? JSON.stringify(nextDubs) : v.dubbed_tracks,
                                        v.id
                                    ]
                                )
                            }
                        }
                    })

                    syncCourseVaultMetadata(course.id)
                    movedCount++
                } else {
                    const nextFolder = allocateOnlineCourseFolder(destRoot, course.title)
                    run('UPDATE courses SET folder_path = ? WHERE id = ?', [nextFolder, course.id])

                    const safeKey = (path.basename(String(course.id || '')).replace(/[^a-zA-Z0-9._-]/g, '_')) || 'shared'
                    const legacyShotsDir = path.join(getDataDir(), 'screenshots', safeKey)
                    if (fs.existsSync(legacyShotsDir)) {
                        const targetShotsDir = getScreenshotsDir(nextFolder)
                        if (targetShotsDir) {
                            for (const entry of fs.readdirSync(legacyShotsDir, { withFileTypes: true })) {
                                if (!entry.isFile()) continue
                                const dst = path.join(targetShotsDir, entry.name)
                                if (!fs.existsSync(dst)) {
                                    fs.copyFileSync(path.join(legacyShotsDir, entry.name), dst)
                                }
                            }
                        }
                    }

                    syncCourseVaultMetadata(course.id)
                    syncCourseNotesToVault(course.id)
                    syncCourseCanvasToVault(course.id)
                    materializedCount++
                }
            } catch (err) {
                failed.push({ id: course.id, title: course.title, error: err.message })
            }
        }

        res.json({
            success: true,
            movedCount,
            materializedCount,
            failed,
            targetRoot: destRoot
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// GET /api/courses/:id
router.get('/:id', (req, res) => {
    try {
        const course = getOne(
            `SELECT c.*,
                    (SELECT MAX(v.last_watched_at) FROM videos v WHERE v.course_id = c.id) AS latest_video_watched_at
             FROM courses c
             WHERE c.id = ?`,
            [req.params.id]
        )
        if (!course) return res.status(404).json({ error: 'Course not found' })

        res.json(mapCourseRow(course))
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// GET /api/courses/:id/thumbnail
router.get('/:id/thumbnail', (req, res) => {
    try {
        const course = getOne('SELECT thumbnail_data FROM courses WHERE id = ?', [req.params.id])
        if (!course || !course.thumbnail_data) return res.status(404).send('Not found')
        
        const data = course.thumbnail_data
        if (data.startsWith('data:')) {
            const matches = data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/)
            if (matches && matches.length === 3) {
                res.setHeader('Content-Type', matches[1])
                res.setHeader(
                    'Cache-Control',
                    req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache'
                )
                return res.send(Buffer.from(matches[2], 'base64'))
            }
        }
        res.redirect(data)
    } catch (err) {
        res.status(500).send(err.message)
    }
})

// POST /api/courses
router.post('/', (req, res) => {
    const data = req.body
    if (!data.id || !data.title) {
        return res.status(400).json({ error: 'Missing required fields' })
    }

    try {
        const now = new Date().toISOString()
        const sourceType = data.sourceType || 'local'
        let resolvedFolderPath = data.folderPath || null
        if (sourceType !== 'local' && !resolvedFolderPath) {
            resolvedFolderPath = allocateOnlineCourseFolder(getConfiguredOnlineCoursesRoot(), data.title)
        }

        run(`
            INSERT INTO courses (
                id, title, original_title, description, instructor, tags,
                thumbnail_data, folder_path, source_type, course_url, language,
                date_added, date_modified, last_accessed, last_accessed_click_time,
                total_duration, total_videos, completed_videos, completion_percentage,
                custom_metadata, "order"
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            data.id, data.title, data.originalTitle || null, data.description || '', data.instructor || '',
            JSON.stringify(data.tags || []), data.thumbnailData || null, resolvedFolderPath,
            sourceType, data.courseUrl || null, data.language || 'en', data.dateAdded || now, data.dateModified || now,
            data.lastAccessed || now, data.lastAccessedClickTime || null, data.totalDuration || 0,
            data.totalVideos || 0, data.completedVideos || 0, data.completionPercentage || 0,
            JSON.stringify(data.customMetadata || {}), data.order || 0
        ])

        if (resolvedFolderPath && fs.existsSync(resolvedFolderPath)) {
            syncCourseVaultMetadata(data.id)
        }

        res.status(201).json({ success: true, id: data.id, folderPath: resolvedFolderPath })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// Exportable function to recalculate a single course's progress
export function recalculateCourseProgress(courseId, dbMode = null) {
    const course = getOne(
        'SELECT source_type, course_url, total_videos, total_duration, completed_videos, completion_percentage FROM courses WHERE id = ?',
        [courseId]
    )
    if (!course) {
        return { completedVideos: 0, totalVideos: 0, totalDuration: 0, completionPercentage: 0 }
    }

    // External-link courses manage summary counts manually; external-lesson video rows only anchor notes/canvas.
    if (course.source_type === 'external-link') {
        return {
            completedVideos: course.completed_videos || 0,
            totalVideos: course.total_videos || 0,
            totalDuration: course.total_duration || 0,
            completionPercentage: course.completion_percentage || 0
        }
    }

    let mode = dbMode
    if (!mode) {
        const modeRow = getOne("SELECT value FROM settings WHERE key = 'progressCalculationMode'")
        try {
             mode = modeRow ? JSON.parse(modeRow.value) : 'videos'
        } catch {
             mode = 'videos'
        }
    }

    // Heal any orphaned videos left behind by deleted modules before PRAGMA foreign_keys persistence fix
    const hasOrphanedVideos = getOne(
        'SELECT 1 as found FROM videos WHERE course_id = ? AND NOT EXISTS (SELECT 1 FROM modules m WHERE m.id = videos.module_id) LIMIT 1',
        [courseId]
    )
    if (hasOrphanedVideos) {
        run(
            'DELETE FROM videos WHERE course_id = ? AND NOT EXISTS (SELECT 1 FROM modules m WHERE m.id = videos.module_id)',
            [courseId]
        )
    }

    const videos = getAll(
        'SELECT is_completed, duration FROM videos WHERE course_id = ?',
        [courseId]
    )
    const totalVideos = videos.length
    if (totalVideos === 0) {
        // External-link courses manage summary counts manually without rows in `videos`
        if (course.source_type === 'external-link' || Boolean(course.course_url)) {
            return {
                completedVideos: course.completed_videos || 0,
                totalVideos: course.total_videos || 0,
                totalDuration: course.total_duration || 0,
                completionPercentage: course.completion_percentage || 0
            }
        }

        run(
            'UPDATE courses SET total_videos = 0, total_duration = 0, completed_videos = 0, completion_percentage = 0 WHERE id = ?',
            [courseId]
        )
        return { completedVideos: 0, totalVideos: 0, totalDuration: 0, completionPercentage: 0 }
    }

    const totalDuration = videos.reduce((s, v) => s + Math.max(0, Number(v.duration) || 0), 0)
    const completedVideos = videos.filter(v => Number(v.is_completed) === 1).length
    let completionPercentage

    if (completedVideos === totalVideos) {
        completionPercentage = 100
    } else if (mode === 'duration') {
        if (totalDuration > 0) {
            // Course completion only sums checked/completed videos so playback resume (`watch_progress`) stays independent.
            const completedDuration = videos.reduce((s, v) => {
                if (Number(v.is_completed) !== 1) return s
                return s + Math.max(0, Number(v.duration) || 0)
            }, 0)

            completionPercentage = (completedDuration / totalDuration) * 100

            // Do not let durationless incomplete videos make the course appear 100% completed
            const hasIncompleteWithoutDuration = videos.some(
                v => Number(v.is_completed) !== 1 && Math.max(0, Number(v.duration) || 0) === 0
            )
            if (hasIncompleteWithoutDuration && completionPercentage >= 100) {
                completionPercentage = 99
            } else if (completionPercentage >= 100) {
                // Keep incomplete courses below strict 100% due to float arithmetic
                completionPercentage = 99.9
            }
        } else {
            // Durationless courses (e.g. unprobed .mkv/YouTube) fall back to completed video ratio
            completionPercentage = (completedVideos / totalVideos) * 100
        }
    } else {
        // Default: progress based on completed video count
        completionPercentage = (completedVideos / totalVideos) * 100
    }

    completionPercentage = Math.min(100, Math.max(0, completionPercentage))

    run(
        'UPDATE courses SET total_videos = ?, total_duration = ?, completed_videos = ?, completion_percentage = ? WHERE id = ?',
        [totalVideos, totalDuration, completedVideos, completionPercentage, courseId]
    )
    
    return { completedVideos, totalVideos, totalDuration, completionPercentage }
}

// POST /api/courses/recalculate-progress — MUST be before PUT /:id
router.post('/recalculate-progress', (req, res) => {
    const { mode } = req.body || {} // 'videos' | 'duration'

    try {
        const courses = getAll('SELECT id FROM courses')

        transaction(() => {
            if (mode === 'videos' || mode === 'duration') {
                const now = new Date().toISOString()
                run(`
                    INSERT INTO settings (key, value, updated_at)
                    VALUES ('progressCalculationMode', ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value = excluded.value,
                        updated_at = excluded.updated_at
                `, [JSON.stringify(mode), now])
            }
            for (const course of courses) {
                recalculateCourseProgress(course.id, mode || null)
            }
        })

        res.json({ success: true, coursesUpdated: courses.length })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// POST /api/courses/:id/recalculate-progress — Recheck and recalculate a single course's progress
router.post('/:id/recalculate-progress', (req, res) => {
    const { id } = req.params
    const { mode } = req.body || {}

    try {
        const existing = getOne(
            'SELECT id, total_videos, total_duration, completed_videos, completion_percentage FROM courses WHERE id = ?',
            [id]
        )
        if (!existing) return res.status(404).json({ error: 'Course not found' })

        const previous = {
            completedVideos: existing.completed_videos || 0,
            totalVideos: existing.total_videos || 0,
            totalDuration: existing.total_duration || 0,
            completionPercentage: existing.completion_percentage || 0
        }

        const stats = recalculateCourseProgress(id, mode || null)
        const updatedCourse = getOne('SELECT * FROM courses WHERE id = ?', [id])

        res.json({
            success: true,
            previous,
            ...stats,
            course: mapCourseRow(updatedCourse)
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// PUT /api/courses/reorder — MUST be before PUT /:id to avoid route shadowing
router.put('/reorder', (req, res) => {
    const { updates } = req.body // Array of { id, order }

    if (!Array.isArray(updates)) {
        return res.status(400).json({ error: 'Updates must be an array' })
    }

    try {
        transaction(() => {
            for (const update of updates) {
                if (update.id && update.order !== undefined) {
                    run('UPDATE courses SET "order" = ? WHERE id = ?', [update.order, update.id])
                }
            }
        })
        res.json({ success: true })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// POST /api/courses/:id/hydrate-vault — restore notes, canvas, metadata from .tutin/
router.post('/:id/hydrate-vault', (req, res) => {
    const { id } = req.params
    try {
        const course = getOne('SELECT * FROM courses WHERE id = ?', [id])
        if (!course) return res.status(404).json({ error: 'Course not found' })

        const courseFolder = course.folder_path
        if (!courseFolder || !fs.existsSync(courseFolder)) {
            return res.json({ success: true, message: 'No local folder to hydrate' })
        }

        const vaultData = loadFullVaultData(courseFolder)
        const rawVaultCanvas = loadVaultCanvas(courseFolder)
        if (!vaultData && !rawVaultCanvas) {
            return res.json({ success: true, message: 'No .tutin vault found' })
        }

        let hydratedNotes = 0
        let hydratedNodes = 0
        let hydratedEdges = 0
        let hydratedSummaries = 0

        transaction(() => {
            const needsVideos =
                (Array.isArray(vaultData?.notes) && vaultData.notes.length > 0) ||
                (vaultData?.summaries?.files?.length > 0) ||
                (Array.isArray(rawVaultCanvas?.cards) && rawVaultCanvas.cards.length > 0)
            const videos = needsVideos
                ? getAll('SELECT id, title, file_name, file_path, youtube_id, url, "order" FROM videos WHERE course_id = ? ORDER BY "order" ASC', [id])
                : []

            // 1. Hydrate Metadata if available
            if (vaultData?.metadata) {
                const meta = vaultData.metadata
                const updates = []
                const params = []

                if (meta.instructor && !course.instructor) {
                    updates.push('instructor = ?')
                    params.push(meta.instructor)
                }
                if (meta.language && course.language === 'en' && meta.language !== 'en') {
                    updates.push('language = ?')
                    params.push(meta.language)
                }
                if (meta.tags && Array.isArray(meta.tags) && meta.tags.length > 0) {
                    const currentTags = JSON.parse(course.tags || '[]')
                    const mergedTags = Array.from(new Set([...currentTags, ...meta.tags]))
                    updates.push('tags = ?')
                    params.push(JSON.stringify(mergedTags))
                }
                if (meta.description && !course.description) {
                    updates.push('description = ?')
                    params.push(meta.description)
                }

                if (!course.thumbnail_data) {
                    const vaultCover = loadVaultCoverDataUrl(courseFolder) || meta.thumbnailData || null
                    if (vaultCover) {
                        updates.push('thumbnail_data = ?')
                        params.push(vaultCover)
                    }
                }

                if (updates.length > 0) {
                    params.push(id)
                    run(`UPDATE courses SET ${updates.join(', ')} WHERE id = ?`, params)
                }
            } else if (!course.thumbnail_data) {
                const vaultCover = loadVaultCoverDataUrl(courseFolder)
                if (vaultCover) {
                    run('UPDATE courses SET thumbnail_data = ? WHERE id = ?', [vaultCover, id])
                }
            }

            // 2. Hydrate Notes (guard against ID collision if a .tutin vault was copied from another course)
            const rekeyedNoteIds = new Map()
            if (Array.isArray(vaultData?.notes) && vaultData.notes.length > 0) {
                const now = new Date().toISOString()

                for (const note of vaultData.notes) {
                    let matchedVideo = null
                    if (note.relativeVideoPath) {
                        const normNoteRel = note.relativeVideoPath.replace(/\\/g, '/').toLowerCase()
                        matchedVideo = videos.find(v => {
                            if (!v.file_path) return false
                            const normVRel = path.relative(courseFolder, v.file_path).replace(/\\/g, '/').toLowerCase()
                            return normVRel === normNoteRel
                        })
                    }

                    if (!matchedVideo && note.videoFileName) {
                        const noteFn = note.videoFileName.toLowerCase()
                        matchedVideo = videos.find(v => (v.file_name || '').toLowerCase() === noteFn)
                    }

                    if (!matchedVideo && note.youtubeId) {
                        matchedVideo = videos.find(v => v.youtube_id && v.youtube_id === note.youtubeId)
                    }

                    if (!matchedVideo && note.videoUrl) {
                        matchedVideo = videos.find(v => v.url && v.url === note.videoUrl)
                    }

                    if (!matchedVideo && note.videoId) {
                        matchedVideo = videos.find(v => v.id === note.videoId)
                    }

                    if (!matchedVideo && (note.videoTitle || typeof note.videoOrder === 'number')) {
                        matchedVideo =
                            videos.find(v => note.videoTitle && v.title === note.videoTitle && (typeof note.videoOrder !== 'number' || v.order === note.videoOrder)) ||
                            (typeof note.videoOrder === 'number' ? videos[note.videoOrder] : null)
                    }

                    if (matchedVideo) {
                        const existingOwner = getOne('SELECT id, course_id FROM notes WHERE id = ?', [note.id])
                        const targetNoteId = existingOwner && existingOwner.course_id !== id
                            ? `${id}_${note.id}`
                            : note.id
                        if (targetNoteId !== note.id) {
                            rekeyedNoteIds.set(note.id, targetNoteId)
                        }
                        const existingTarget = existingOwner?.course_id === id
                            ? existingOwner
                            : getOne('SELECT id, course_id FROM notes WHERE id = ?', [targetNoteId])

                        const rewrittenContent = rewriteMediaUrlCourseId(note.content || '', id)
                        const rewrittenImages = (note.images || []).map(img => rewriteMediaUrlCourseId(img, id))
                        const imagesJson = JSON.stringify(rewrittenImages)
                        const tagsJson = JSON.stringify(note.tags || [])

                        if (existingTarget && existingTarget.course_id === id) {
                            run(`
                                UPDATE notes SET 
                                    video_id = ?, timestamp = ?, content = ?, 
                                    images = ?, tags = ?, source_url = ?, updated_at = ?
                                WHERE id = ? AND course_id = ?
                            `, [
                                matchedVideo.id, note.timestamp || 0, rewrittenContent,
                                imagesJson, tagsJson, note.sourceUrl || null, note.updatedAt || now, targetNoteId, id
                            ])
                        } else {
                            run(`
                                INSERT INTO notes (
                                    id, video_id, course_id, timestamp, content, images, tags, source_url, created_at, updated_at
                                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                            `, [
                                targetNoteId, matchedVideo.id, id, note.timestamp || 0,
                                rewrittenContent, imagesJson, tagsJson, note.sourceUrl || null,
                                note.createdAt || now, note.updatedAt || now
                            ])
                        }
                        hydratedNotes++
                    }
                }
            }

            // 3. Hydrate Canvas (supports both Canvas v2 and legacy Canvas v1 vaults)
            if (rawVaultCanvas) {
                const scopeCanvasId = (table, rawId, map) => {
                    if (!rawId) return rawId
                    const owner = getOne(`SELECT course_id FROM ${table} WHERE id = ?`, [rawId])
                    if (owner && owner.course_id !== id) {
                        const scoped = `${id}_${rawId}`
                        map.set(rawId, scoped)
                        return scoped
                    }
                    return rawId
                }
                const rekeyedGroupIds = new Map()
                const rekeyedCardIds = new Map()

                const hydratedGroups = Array.isArray(rawVaultCanvas.groups)
                    ? rawVaultCanvas.groups.map(g => {
                        let nextGroupId
                        if (g.kind === 'video-artboard' && typeof g.lessonIdx === 'number') {
                            nextGroupId = `vgroup-${id}-${g.lessonIdx}`
                            if (g.id) rekeyedGroupIds.set(g.id, nextGroupId)
                        } else {
                            nextGroupId = scopeCanvasId('canvas_groups', g.id, rekeyedGroupIds)
                        }
                        return { ...g, id: nextGroupId }
                    })
                    : undefined

                const hydratedCards = Array.isArray(rawVaultCanvas.cards)
                    ? rawVaultCanvas.cards.map(c => {
                        const mappedOriginVideo =
                            typeof c.originLessonIdx === 'number' && videos[c.originLessonIdx]
                                ? videos[c.originLessonIdx].id
                                : c.originVideoId
                        return {
                            ...c,
                            id: scopeCanvasId('canvas_nodes', c.id, rekeyedCardIds),
                            noteId: c.noteId ? (rekeyedNoteIds.get(c.noteId) ?? c.noteId) : c.noteId,
                            groupId: c.groupId ? (rekeyedGroupIds.get(c.groupId) ?? c.groupId) : c.groupId,
                            originVideoId: mappedOriginVideo,
                            htmlContent: rewriteMediaUrlCourseId(c.htmlContent || '', id),
                            imageSrc: rewriteMediaUrlCourseId(c.imageSrc, id),
                        }
                    })
                    : undefined

                const hydratedLegacyNodes = Array.isArray(rawVaultCanvas.nodes)
                    ? rawVaultCanvas.nodes.map(n => ({
                        ...n,
                        id: scopeCanvasId('canvas_nodes', n.id, rekeyedCardIds),
                        noteId: n.noteId ? (rekeyedNoteIds.get(n.noteId) ?? n.noteId) : n.noteId,
                        content: rewriteMediaUrlCourseId(n.content || '', id),
                    }))
                    : undefined

                const hydratedEdges = Array.isArray(rawVaultCanvas.edges)
                    ? rawVaultCanvas.edges.map(e => {
                        const existingEdge = getOne('SELECT course_id FROM canvas_edges WHERE id = ?', [e.id])
                        const edgeId = existingEdge && existingEdge.course_id !== id ? `${id}_${e.id}` : e.id
                        const rawFrom = e.fromId || e.fromNodeId
                        const rawTo = e.toId || e.toNodeId
                        return {
                            ...e,
                            id: edgeId,
                            fromId: rekeyedCardIds.get(rawFrom) ?? rawFrom,
                            toId: rekeyedCardIds.get(rawTo) ?? rawTo,
                        }
                    })
                    : undefined

                const hydratedStrokes = Array.isArray(rawVaultCanvas.strokes)
                    ? rawVaultCanvas.strokes.map(s => {
                        const existingStroke = getOne('SELECT course_id FROM canvas_strokes WHERE id = ?', [s.id])
                        return {
                            ...s,
                            id: existingStroke && existingStroke.course_id !== id ? `${id}_${s.id}` : s.id,
                            parentGroupId: s.parentGroupId
                                ? (rekeyedGroupIds.get(s.parentGroupId) ?? s.parentGroupId)
                                : s.parentGroupId,
                        }
                    })
                    : undefined

                const canvasPayload = {
                    ...rawVaultCanvas,
                    groups: hydratedGroups,
                    cards: hydratedCards,
                    edges: hydratedEdges,
                    strokes: hydratedStrokes,
                    nodes: hydratedLegacyNodes,
                }
                writeCanvasPayloadToDb(id, canvasPayload, { insideTransaction: true })
                hydratedNodes = canvasPayload.cards?.length ?? canvasPayload.nodes?.length ?? 0
                hydratedEdges = canvasPayload.edges?.length ?? 0
            }

            // 4. Hydrate Summaries
            if (vaultData?.summaries?.files?.length > 0) {
                const now = new Date().toISOString()
                for (const s of vaultData.summaries.files) {
                    const baseNameLower = (s.baseName || '').toLowerCase()
                    const matchedVideo = videos.find(v => {
                        const vBase = path.basename(v.file_name || '', path.extname(v.file_name || '')).toLowerCase()
                        return vBase === baseNameLower
                    })
                    if (matchedVideo) {
                        run(`UPDATE videos SET has_summary = 1, summary_generated_at = COALESCE(summary_generated_at, ?) WHERE id = ?`, [now, matchedVideo.id])
                        hydratedSummaries++
                    }
                }
            }
        })

        res.json({
            success: true,
            hydrated: {
                notes: hydratedNotes,
                nodes: hydratedNodes,
                edges: hydratedEdges,
                summaries: hydratedSummaries
            }
        })
    } catch (err) {
        console.error('Failed to hydrate vault:', err)
        res.status(500).json({ error: err.message })
    }
})

// PUT /api/courses/reorder
router.put('/reorder', (req, res) => {
    const { updates } = req.body
    if (!Array.isArray(updates)) {
        return res.status(400).json({ error: 'updates must be an array' })
    }
    try {
        transaction(() => {
            for (const item of updates) {
                if (item?.id && item?.order !== undefined) {
                    run('UPDATE courses SET "order" = ? WHERE id = ?', [item.order, item.id])
                }
            }
        })
        res.json({ success: true })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// PUT /api/courses/:id
router.put('/:id', (req, res) => {
    const id = req.params.id
    const data = req.body

    try {
        const course = getOne('SELECT * FROM courses WHERE id = ?', [id])
        if (!course) return res.status(404).json({ error: 'Course not found' })

        // Extract and format fields to update
        const updateFields = []
        const params = []

        const fieldMap = {
            title: 'title',
            originalTitle: 'original_title',
            description: 'description',
            instructor: 'instructor',
            thumbnailData: 'thumbnail_data',
            folderPath: 'folder_path',
            sourceType: 'source_type',
            courseUrl: 'course_url',
            language: 'language',
            dateModified: 'date_modified',
            lastAccessed: 'last_accessed',
            lastAccessedClickTime: 'last_accessed_click_time',
            totalDuration: 'total_duration',
            totalVideos: 'total_videos',
            completedVideos: 'completed_videos',
            completionPercentage: 'completion_percentage',
            order: '"order"'
        }

        for (const [key, dbField] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                if (key === 'thumbnailData' && typeof data[key] === 'string' && data[key].includes('/api/courses/')) {
                    continue
                }
                updateFields.push(`${dbField} = ?`)
                params.push(data[key])
            }
        }

        if (data.tags !== undefined) {
            updateFields.push('tags = ?')
            params.push(JSON.stringify(data.tags))
        }

        if (data.customMetadata !== undefined) {
            updateFields.push('custom_metadata = ?')
            params.push(JSON.stringify(data.customMetadata))
        }

        if (updateFields.length > 0) {
            if (data.dateModified === undefined) {
                updateFields.push('date_modified = ?')
                params.push(new Date().toISOString())
            }
            // Add ID to params
            params.push(id)
            run(`UPDATE courses SET ${updateFields.join(', ')} WHERE id = ?`, params)
        }

        // Sync metadata to .tutin/metadata.json
        syncCourseVaultMetadata(id)

        res.json({ success: true })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// POST /api/courses/:id/external-lesson
// Find or create a lightweight video lesson row for an external course URL so notes & Canvas stay linked.
function normalizeExternalLessonUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim()
    if (!trimmed) return ''
    try {
        const parsed = new URL(trimmed)
        parsed.hash = ''
        const trackingKeys = []
        parsed.searchParams.forEach((_val, key) => {
            if (/^(?:utm_|fbclid$|gclid$|ref$|t$|start$|feature$|si$)/i.test(key)) {
                trackingKeys.push(key)
            }
        })
        for (const key of trackingKeys) {
            parsed.searchParams.delete(key)
        }
        const normalizedPath = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname
        parsed.pathname = normalizedPath
        return parsed.toString()
    } catch {
        return trimmed.replace(/#.*$/, '').replace(/\/+$/, '')
    }
}

router.post('/:id/external-lesson', (req, res) => {
    const courseId = req.params.id
    const { sectionKey, title, url } = req.body ?? {}
    const cleanSectionKey = String(sectionKey || '').trim()
    const cleanTitle = String(title || '').trim()
    const normalizedUrl = normalizeExternalLessonUrl(url)
    const isNamedSection = Boolean(cleanSectionKey || cleanTitle)

    if (!isNamedSection && !normalizedUrl) {
        return res.status(400).json({ error: 'Section title or URL is required' })
    }

    try {
        const course = getOne('SELECT id, title FROM courses WHERE id = ?', [courseId])
        if (!course) {
            return res.status(404).json({ error: 'Course not found' })
        }

        const existingVideos = getAll(
            'SELECT id, course_id, module_id, title, file_name, url, "order" FROM videos WHERE course_id = ? ORDER BY "order" ASC',
            [courseId]
        )

        if (isNamedSection) {
            const lowerTitle = cleanTitle.toLowerCase()
            const matchedSection = existingVideos.find((v) => {
                if (cleanSectionKey && String(v.file_name || '').trim() === cleanSectionKey) {
                    return true
                }
                if (lowerTitle && String(v.title || '').trim().toLowerCase() === lowerTitle) {
                    return true
                }
                return false
            })

            if (matchedSection) {
                return res.json({
                    created: false,
                    video: {
                        id: matchedSection.id,
                        courseId: matchedSection.course_id,
                        moduleId: matchedSection.module_id,
                        title: matchedSection.title,
                        sectionKey: matchedSection.file_name || cleanSectionKey,
                        url: matchedSection.url || normalizedUrl,
                        order: matchedSection.order || 0
                    }
                })
            }
        } else {
            const matched = existingVideos.find((v) => v.url && normalizeExternalLessonUrl(v.url) === normalizedUrl)
            if (matched) {
                return res.json({
                    created: false,
                    video: {
                        id: matched.id,
                        courseId: matched.course_id,
                        moduleId: matched.module_id,
                        title: matched.title,
                        url: matched.url || normalizedUrl,
                        order: matched.order || 0
                    }
                })
            }
        }

        const now = new Date().toISOString()
        let targetModule = getOne(
            'SELECT id FROM modules WHERE course_id = ? ORDER BY "order" ASC LIMIT 1',
            [courseId]
        )
        if (!targetModule) {
            const moduleId = `mod_ext_${courseId}`
            run(
                `INSERT INTO modules (id, course_id, title, "order", total_duration, total_videos, completed_videos, date_added)
                 VALUES (?, ?, ?, 0, 0, 0, 0, ?)`,
                [moduleId, courseId, isNamedSection ? 'Sections' : 'Lessons', now]
            )
            targetModule = { id: moduleId }
        }

        const maxOrderRow = getOne(
            'SELECT MAX("order") as maxOrder FROM videos WHERE course_id = ?',
            [courseId]
        )
        const nextOrder = (Number.isFinite(Number(maxOrderRow?.maxOrder)) ? Number(maxOrderRow.maxOrder) : -1) + 1
        const lessonTitle = cleanTitle || (isNamedSection ? 'General' : `Lesson ${nextOrder + 1}`)
        const videoId = `vid_ext_${crypto.randomBytes(6).toString('hex')}`

        run(
            `INSERT INTO videos (
                id, course_id, module_id, title, file_name, file_path, duration, "order", url
            ) VALUES (?, ?, ?, ?, ?, '', 0, ?, ?)`,
            [videoId, courseId, targetModule.id, lessonTitle, cleanSectionKey, nextOrder, normalizedUrl]
        )

        syncCourseVaultMetadata(courseId)

        res.status(201).json({
            created: true,
            video: {
                id: videoId,
                courseId,
                moduleId: targetModule.id,
                title: lessonTitle,
                sectionKey: cleanSectionKey,
                url: normalizedUrl,
                order: nextOrder
            }
        })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// POST /api/courses/:id/access
// Record qualified course engagement (player playback threshold or sustained external link visit)
router.post('/:id/access', (req, res) => {
    const { type = 'player', timestamp } = req.body ?? {}
    try {
        const existing = getOne('SELECT id FROM courses WHERE id = ?', [req.params.id])
        if (!existing) {
            return res.status(404).json({ error: 'Course not found' })
        }

        const parsedTime =
            typeof timestamp === 'string' && !Number.isNaN(Date.parse(timestamp))
                ? new Date(timestamp).toISOString()
                : new Date().toISOString()

        if (type === 'external') {
            run(
                'UPDATE courses SET last_accessed = ?, last_accessed_click_time = ? WHERE id = ?',
                [parsedTime, parsedTime, req.params.id]
            )
        } else {
            run(
                'UPDATE courses SET last_accessed = ? WHERE id = ?',
                [parsedTime, req.params.id]
            )
        }

        res.json({ success: true, lastAccessed: parsedTime })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

// DELETE /api/courses/:id
router.delete('/:id', (req, res) => {
    try {
        // SQLite will cascade delete modules, videos, notes if PRAGMA foreign_keys = ON
        run('DELETE FROM courses WHERE id = ?', [req.params.id])
        res.json({ success: true })
    } catch (err) {
        res.status(500).json({ error: err.message })
    }
})

export default router
