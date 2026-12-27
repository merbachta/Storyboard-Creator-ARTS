import { Hono } from "npm:hono"
import { cors } from "npm:hono/cors"
import { logger } from "npm:hono/logger"
import { createClient } from "jsr:@supabase/supabase-js@2.49.8"
import * as kv from "./kv_store.ts"
const app = new Hono()

const functionRoutePaths = (route: string) => [
  route,
  `/make-server-c6ddaedf${route}`,
  `/functions/v1/make-server-c6ddaedf${route}`,
  `/functions/v1/make-server-c6ddaedf/make-server-c6ddaedf${route}`,
]

interface ModificationsSettingRequest {
  passcode?: unknown
  enabled?: unknown
}

interface PublicStoryboardManifest {
  version: 1
  sequences: Array<{
    name: string
    frames: Array<{
      caption: string
      aspectRatio?: string
      movementIds?: string[]
      imageUrl: string | null
      audioUrl: string | null
    }>
  }>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isPublicMediaUrl(value: unknown): value is string | null {
  if (value === null) return true
  if (typeof value !== "string") return false
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:"
  } catch {
    return false
  }
}

function isPublicStoryboardManifest(
  value: unknown,
): value is PublicStoryboardManifest {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.sequences)
  ) {
    return false
  }
  return value.sequences.every(
    (sequence) =>
      isRecord(sequence) &&
      typeof sequence.name === "string" &&
      Array.isArray(sequence.frames) &&
      sequence.frames.every(
        (frame) =>
          isRecord(frame) &&
          typeof frame.caption === "string" &&
          (frame.aspectRatio === undefined || typeof frame.aspectRatio === "string") &&
          (frame.movementIds === undefined ||
            (Array.isArray(frame.movementIds) &&
              frame.movementIds.every((movementId) => typeof movementId === "string"))) &&
          isPublicMediaUrl(frame.imageUrl) &&
          isPublicMediaUrl(frame.audioUrl),
      ),
  )
}

// Enable logger
app.use("*", logger(console.log))

// Enable CORS for all routes and methods
app.use(
  "/*",
  cors({
    origin: "*",
    allowHeaders: ["Content-Type", "Authorization", "apikey"],
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    exposeHeaders: ["Content-Length"],
    maxAge: 600,
  }),
)

app.on("GET", functionRoutePaths("/interactive-html"), async (c) => {
  const file = c.req.query("file")
  if (
    !file ||
    file.includes("/") ||
    file.includes("\\") ||
    !file.endsWith(".html")
  ) {
    return c.text("Invalid HTML file", 400, {
      "Content-Type": "text/plain; charset=utf-8",
    })
  }

  const projectUrl = Deno.env.get("SUPABASE_URL")
  if (!projectUrl) {
    return c.text("Supabase URL is not configured", 500, {
      "Content-Type": "text/plain; charset=utf-8",
    })
  }

  const storageUrl =
    `${projectUrl}/storage/v1/object/public/storyboard-images/__interactive/` +
    encodeURIComponent(file)
  const storageResponse = await fetch(storageUrl)

  if (!storageResponse.ok) {
    return c.text("Interactive storyboard not found", storageResponse.status, {
      "Content-Type": "text/plain; charset=utf-8",
    })
  }

  const html = await storageResponse.text()
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": "inline",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
    },
  })
})

app.on("GET", functionRoutePaths("/modifications"), async (c) => {
  try {
    const enabled = await kv.get("storyboard_modifications_enabled")
    c.header("Cache-Control", "no-store")
    return c.json({ enabled: typeof enabled === "boolean" ? enabled : true })
  } catch (error) {
    console.error("Unable to read the shared modifications setting", error)
    return c.json({ error: "Unable to read the modifications setting" }, 500)
  }
})

app.on("POST", functionRoutePaths("/modifications"), async (c) => {
  const expectedPasscode = Deno.env.get("MODIFICATIONS_PASSCODE")
  if (!expectedPasscode) {
    return c.json(
      { error: "The modifications passcode is not configured" },
      500,
    )
  }

  let request: ModificationsSettingRequest
  try {
    request = await c.req.json()
  } catch {
    return c.json({ error: "Invalid request body" }, 400)
  }

  if (
    typeof request.passcode !== "string" ||
    request.passcode !== expectedPasscode
  ) {
    return c.json({ error: "Incorrect passcode" }, 401)
  }
  if (typeof request.enabled !== "boolean") {
    return c.json({ error: "The enabled value must be a boolean" }, 400)
  }

  try {
    await kv.set("storyboard_modifications_enabled", request.enabled)
    return c.json({ enabled: request.enabled })
  } catch (error) {
    console.error("Unable to update the shared modifications setting", error)
    return c.json({ error: "Unable to update the modifications setting" }, 500)
  }
})

app.on("POST", functionRoutePaths("/storyboards"), async (c) => {
  let request: unknown
  try {
    request = await c.req.json()
  } catch {
    return c.json({ error: "Invalid request body" }, 400)
  }

  if (
    !isRecord(request) ||
    typeof request.manifestPath !== "string" ||
    !/^__public-storyboards\/storyboard-[A-Za-z0-9-]+\.json$/.test(
      request.manifestPath,
    ) ||
    !isPublicStoryboardManifest(request.manifest)
  ) {
    return c.json({ error: "Invalid storyboard data" }, 400)
  }

  const manifestPath = request.manifestPath
  const manifest = request.manifest
  const serializedManifest = JSON.stringify(manifest)
  if (
    new TextEncoder().encode(serializedManifest).byteLength >
    10 * 1024 * 1024
  ) {
    return c.json({ error: "Storyboard is too large" }, 413)
  }

  const projectUrl = Deno.env.get("SUPABASE_URL")
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  if (!projectUrl || !serviceRoleKey) {
    return c.json({ error: "Supabase storage is not configured" }, 500)
  }

  try {
    const storage = createClient(projectUrl, serviceRoleKey)
    const { error } = await storage.storage
      .from("storyboard-images")
      .upload(
        manifestPath,
        new Blob([serializedManifest], { type: "application/json" }),
        { contentType: "application/json", cacheControl: "0", upsert: true },
      )
    if (error) throw error
    return c.json({ saved: true })
  } catch (error) {
    console.error("Unable to save the public storyboard manifest", error)
    return c.json({ error: "Unable to save the storyboard" }, 500)
  }
})

// Health check endpoint
app.on(
  "GET",
  [
    ...functionRoutePaths("/health"),
    "/",
    "/make-server-c6ddaedf",
    "/functions/v1/make-server-c6ddaedf",
  ],
  (c) => {
    return c.json({ status: "ok" })
  },
)

Deno.serve(app.fetch)
