import {
  useState,
  useRef,
  useCallback,
  useEffect,
  DragEvent,
  PointerEvent as ReactPointerEvent,
} from "react"

import { jsPDF } from "jspdf"

import { supabase, BUCKET, isSupabaseConfigured } from "./supabaseClient"

import { projectId, publicAnonKey } from "../utils/supabase/info"

interface UploadedImage {
  id: string

  url: string

  name: string

  folderId: string | null
}

const SCENE_FORMATS = [
  { label: "16:9", aspectRatio: "16 / 9" },
  { label: "1.85:1", aspectRatio: "1.85 / 1" },
  { label: "2.39:1", aspectRatio: "2.39 / 1" },
  { label: "4:3", aspectRatio: "4 / 3" },
  { label: "9:16", aspectRatio: "9 / 16" },
] as const

type SceneAspectRatio = (typeof SCENE_FORMATS)[number]["aspectRatio"]

const DEFAULT_SCENE_ASPECT_RATIO = SCENE_FORMATS[0].aspectRatio

interface ArrowDefinition {
  id: string
  label: string
  category: "camera" | "frame"
  kind: "horizontal" | "vertical" | "diagonal" | "curve" | "pair" | "arc"
  rotation?: number
  mirrored?: boolean
}

const ARROW_BANK: ArrowDefinition[] = [
  { id: "camera-pan-left", label: "Paneo izquierda", category: "camera", kind: "horizontal", rotation: 180 },
  { id: "camera-pan-right", label: "Paneo derecha", category: "camera", kind: "horizontal" },
  { id: "camera-tilt-up", label: "Inclinación arriba", category: "camera", kind: "vertical", rotation: 270 },
  { id: "camera-tilt-down", label: "Inclinación abajo", category: "camera", kind: "vertical", rotation: 90 },
  { id: "camera-dolly-in", label: "Travelling hacia delante", category: "camera", kind: "pair", mirrored: false },
  { id: "camera-dolly-out", label: "Travelling hacia atrás", category: "camera", kind: "pair", mirrored: true },
  { id: "camera-truck-left", label: "Desplazamiento izquierda", category: "camera", kind: "horizontal", rotation: 180 },
  { id: "camera-truck-right", label: "Desplazamiento derecha", category: "camera", kind: "horizontal" },
  { id: "camera-crane-up", label: "Grúa arriba", category: "camera", kind: "vertical", rotation: 270 },
  { id: "camera-crane-down", label: "Grúa abajo", category: "camera", kind: "vertical", rotation: 90 },
  { id: "camera-orbit-left", label: "Órbita izquierda", category: "camera", kind: "arc", rotation: 180 },
  { id: "camera-orbit-right", label: "Órbita derecha", category: "camera", kind: "arc" },
  { id: "camera-zoom-in", label: "Zoom interior", category: "camera", kind: "pair", mirrored: false },
  { id: "camera-zoom-out", label: "Zoom exterior", category: "camera", kind: "pair", mirrored: true },
  { id: "camera-handheld", label: "Cámara en mano", category: "camera", kind: "curve", rotation: 180 },
  { id: "frame-up", label: "Mover arriba", category: "frame", kind: "vertical", rotation: 270 },
  { id: "frame-down", label: "Mover abajo", category: "frame", kind: "vertical", rotation: 90 },
  { id: "frame-left", label: "Mover izquierda", category: "frame", kind: "horizontal", rotation: 180 },
  { id: "frame-right", label: "Mover derecha", category: "frame", kind: "horizontal" },
  { id: "frame-up-left", label: "Mover arriba izquierda", category: "frame", kind: "diagonal", rotation: 225 },
  { id: "frame-up-right", label: "Mover arriba derecha", category: "frame", kind: "diagonal", rotation: 315 },
  { id: "frame-down-left", label: "Mover abajo izquierda", category: "frame", kind: "diagonal", rotation: 135 },
  { id: "frame-down-right", label: "Mover abajo derecha", category: "frame", kind: "diagonal", rotation: 45 },
  { id: "frame-enter-left", label: "Entrada izquierda", category: "frame", kind: "horizontal" },
  { id: "frame-enter-right", label: "Entrada derecha", category: "frame", kind: "horizontal", rotation: 180 },
  { id: "frame-follow-left", label: "Seguimiento izquierda", category: "frame", kind: "curve", rotation: 180 },
  { id: "frame-follow-right", label: "Seguimiento derecha", category: "frame", kind: "curve" },
  { id: "frame-rotate-cw", label: "Rotar a la derecha", category: "frame", kind: "arc" },
  { id: "frame-rotate-ccw", label: "Rotar a la izquierda", category: "frame", kind: "arc", rotation: 180 },
  { id: "frame-stay", label: "Mantenerse", category: "frame", kind: "pair" },
]

interface Folder {
  id: string

  name: string

  collapsed: boolean
}

interface LibraryManifest {
  version: 1

  folders: Array<Pick<Folder, "id" | "name">>

  imageFolderIds: Record<string, string>

  remoteImages?: Record<string, Pick<UploadedImage, "url" | "name">>
}

interface StoryFrame {
  id: string

  imageId: string | null

  caption: string

  aspectRatio: SceneAspectRatio

  movementIds: string[]

  voiceOverUrl: string | null
}

interface Sequence {
  id: string

  name: string

  frames: StoryFrame[]
}

const C = {
  bg: "#f7f7f5",
  surface: "#ffffff",
  sand: "#deded8",
  ink: "#171717",
  inkDim: "#707070",
  gold: "#171717",
  goldDark: "#3d3d3d",
  blue: "#a3a3a3",
  blueDark: "#4a4a4a",
  border: "#deded8",
}

const display = "'Inter', 'Segoe UI', sans-serif"

const sans = "'Inter', 'Segoe UI', sans-serif"

// Kept in the same Supabase Storage bucket as images so folders are shared by

// the link and survive refreshes, unlike a browser-only localStorage setting.

const FOLDERS_MANIFEST = "__storyboard_folders__.json"

const PUBLIC_STORYBOARD_PREFIX = "__public-storyboards/"

const PUBLIC_AUDIO_URL_PREFIX = `https://${projectId}.supabase.co/storage/v1/object/public/${BUCKET}/${PUBLIC_STORYBOARD_PREFIX}audio-`

const SERVER_API = `https://${projectId}.supabase.co/functions/v1/make-server-c6ddaedf`
const MODIFICATIONS_API = `${SERVER_API}/modifications`

interface ModificationsApiResponse {
  enabled?: unknown
  error?: string
}

async function requestModificationsSetting(
  passcode?: string,
  enabled?: boolean,
): Promise<boolean> {
  const response = await fetch(MODIFICATIONS_API, {
    method: passcode === undefined ? "GET" : "POST",

    headers: {
      apikey: publicAnonKey,

      Authorization: `Bearer ${publicAnonKey}`,

      ...(passcode === undefined ? {} : { "Content-Type": "application/json" }),
    },

    ...(passcode === undefined
      ? {}
      : { body: JSON.stringify({ passcode, enabled }) }),
  })

  const result = (await response.json()) as ModificationsApiResponse

  if (!response.ok)
    throw new Error(result.error || `Request failed (${response.status})`)

  if (typeof result.enabled !== "boolean")
    throw new Error("Invalid modifications setting response")

  return result.enabled
}

async function savePublicStoryboard(
  manifestPath: string,
  manifest: PublicStoryboardManifest,
): Promise<void> {
  const response = await fetch(`${SERVER_API}/storyboards`, {
    method: "POST",
    headers: {
      apikey: publicAnonKey,
      Authorization: `Bearer ${publicAnonKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ manifestPath, manifest }),
  })
  const result = (await response.json()) as ModificationsApiResponse
  if (!response.ok)
    throw new Error(result.error || `Request failed (${response.status})`)
}

function makeFrame(
  idx: number,
  aspectRatio: SceneAspectRatio = DEFAULT_SCENE_ASPECT_RATIO,
): StoryFrame {
  return {
    id: `frame-${idx}-${Date.now()}`,
    imageId: null,
    caption: "",
    aspectRatio,
    movementIds: [],
    voiceOverUrl: null,
  }
}

function makeSequence(name: string): Sequence {
  return {
    id: `seq-${Date.now()}-${Math.random()}`,

    name,

    frames: [makeFrame(0)],
  }
}

// Converts any browser-decodable image (PNG, WEBP, GIF, HEIC-via-browser, etc.)

// into a plain JPEG data URL by round-tripping it through a canvas. This is what

// jsPDF's addImage() reliably accepts — feeding it raw fetched bytes of an

// unsupported format silently fails, which is why some images were vanishing

// from the exported PDF.

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)

    if (!res.ok) {
      console.warn(`Exportación: error al descargar (${res.status})`, url)

      return null
    }

    const blob = await res.blob()

    const blobUrl = URL.createObjectURL(blob)

    const dataUrl = await new Promise<string | null>((resolve) => {
      const img = new window.Image()

      img.onload = () => {
        const canvas = document.createElement("canvas")

        canvas.width = img.naturalWidth

        canvas.height = img.naturalHeight

        const ctx = canvas.getContext("2d")

        if (!ctx) {
          resolve(null)
          return
        }

        // Flatten any transparency onto white before JPEG encoding

        ctx.fillStyle = "#ffffff"

        ctx.fillRect(0, 0, canvas.width, canvas.height)

        ctx.drawImage(img, 0, 0)

        resolve(canvas.toDataURL("image/jpeg", 0.9))
      }

      img.onerror = () => {
        console.warn(
          "Exportación: formato de imagen no compatible",
          url,
        )

        resolve(null)
      }

      img.src = blobUrl
    })

    URL.revokeObjectURL(blobUrl)

    return dataUrl
  } catch (err) {
    console.warn("Exportación: error al procesar la imagen", url, err)

    return null
  }
}

// Converts a voice-over's blob: URL into a base64 data URL so the recording can

// be embedded directly inside the exported HTML file. blob: URLs only exist for

// the lifetime of the current page/session — they'd break once the file is

// reopened later or on another device, so this makes the audio self-contained.

async function audioToDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)

    if (!res.ok) return null

    const blob = await res.blob()

    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader()

      reader.onload = () => resolve(reader.result as string)

      reader.onerror = () => resolve(null)

      reader.readAsDataURL(blob)
    })
  } catch {
    return null
  }
}

interface ExportFrame {
  caption: string

  aspectRatio: SceneAspectRatio

  movementIds: string[]

  imageDataUrl: string | null

  audioDataUrl: string | null
}

interface ExportSequence {
  name: string

  frames: ExportFrame[]
}

interface PublicStoryboardFrame {
  caption: string

  aspectRatio?: SceneAspectRatio

  movementIds?: string[]

  imageUrl: string | null

  audioUrl: string | null
}

interface PublicStoryboardSequence {
  name: string

  frames: PublicStoryboardFrame[]
}

interface PublicStoryboardManifest {
  version: 1

  sequences: PublicStoryboardSequence[]
}

interface CropSelection {
  x: number
  y: number
  width: number
  height: number
}

interface CropImageBounds {
  left: number
  top: number
  width: number
  height: number
}

interface CropContainerBounds {
  left: number
  top: number
  width: number
  height: number
}

type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"

interface CropGesture {
  pointerId: number
  mode: "move" | CropHandle
  startX: number
  startY: number
  selection: CropSelection
  imageBounds: CropImageBounds
  containerBounds: CropContainerBounds
  minWidth: number
  minHeight: number
  aspectRatio: number | null
}

const MAX_IMAGE_DIMENSION = 1920
const WEBP_QUALITY = 0.82

function getCropImageBounds(
  container: DOMRect,
  imageWidth: number,
  imageHeight: number,
  zoom = 1,
): CropImageBounds {
  const containerAspectRatio = container.width / container.height
  const imageAspectRatio = imageWidth / imageHeight
  if (imageAspectRatio >= containerAspectRatio) {
    const width = container.width * zoom
    const height = width / imageAspectRatio
    return {
      left: container.left + (container.width - width) / 2,
      top: container.top + (container.height - height) / 2,
      width,
      height,
    }
  }

  const height = container.height * zoom
  const width = height * imageAspectRatio
  return {
    left: container.left + (container.width - width) / 2,
    top: container.top + (container.height - height) / 2,
    width,
    height,
  }
}

function getInitialCropSelection(
  imageWidth: number,
  imageHeight: number,
  previewAspectRatio = 16 / 9,
  lockAspectRatio = false,
): CropSelection {
  const imageAspectRatio = imageWidth / imageHeight
  if (lockAspectRatio) {
    const imageWidthRatio =
      imageAspectRatio >= previewAspectRatio
        ? 1
        : imageAspectRatio / previewAspectRatio
    const imageHeightRatio =
      imageAspectRatio >= previewAspectRatio
        ? previewAspectRatio / imageAspectRatio
        : 1
    const side = Math.min(imageWidthRatio, imageHeightRatio)
    return {
      x: (1 - side) / 2,
      y: (1 - side) / 2,
      width: side,
      height: side,
    }
  }

  if (imageAspectRatio >= previewAspectRatio) {
    const height = previewAspectRatio / imageAspectRatio
    return { x: 0, y: (1 - height) / 2, width: 1, height }
  }

  const width = imageAspectRatio / previewAspectRatio
  return { x: (1 - width) / 2, y: 0, width, height: 1 }
}

function getAspectRatioValue(aspectRatio: SceneAspectRatio): number {
  const [width, height] = aspectRatio.split(" / ").map(Number)
  return width / height
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

async function compressImage(file: File): Promise<File> {
  if (
    file.type === "image/gif" ||
    file.type === "image/svg+xml" ||
    file.type === "image/avif"
  ) {
    return file
  }

  let bitmap: ImageBitmap | null = null
  let image: HTMLImageElement | null = null
  let objectUrl: string | null = null

  try {
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(file)
      } catch {
        bitmap = null
      }
    }

    if (!bitmap) {
      objectUrl = URL.createObjectURL(file)
      image = new Image()
      image.src = objectUrl
      await image.decode()
    }

    const source = bitmap ?? image
    if (!source) return file

    const sourceWidth = bitmap?.width ?? image?.naturalWidth ?? 0
    const sourceHeight = bitmap?.height ?? image?.naturalHeight ?? 0
    if (!sourceWidth || !sourceHeight) return file

    const scale = Math.min(
      1,
      MAX_IMAGE_DIMENSION / Math.max(sourceWidth, sourceHeight),
    )
    const width = Math.max(1, Math.round(sourceWidth * scale))
    const height = Math.max(1, Math.round(sourceHeight * scale))
    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext("2d")
    if (!context) return file

    context.drawImage(source, 0, 0, width, height)
    const preferredType = "image/webp"
    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, preferredType, WEBP_QUALITY),
    )
    if (!encoded) return file

    let outputBlob = encoded
    if (preferredType === "image/webp" && encoded.type !== "image/webp") {
      const fallbackType =
        file.type === "image/png" ? "image/png" : "image/jpeg"
      const fallback = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, fallbackType, WEBP_QUALITY),
      )
      if (fallback) outputBlob = fallback
    }
    if (outputBlob.size >= file.size) return file

    const extension =
      outputBlob.type === "image/webp"
        ? "webp"
        : outputBlob.type === "image/png"
          ? "png"
          : "jpg"
    const baseName = file.name.replace(/\.[^.]+$/, "")
    return new File([outputBlob], `${baseName}.${extension}`, {
      type: outputBlob.type,
      lastModified: file.lastModified,
    })
  } catch (error) {
    console.warn(
      "No se pudo comprimir esta imagen; se enviará el original",
      error,
    )
    return file
  } finally {
    bitmap?.close()
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }
}

function waitForImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    const timeout = window.setTimeout(() => {
      image.src = ""
      reject(new Error("La carga de la imagen agotó el tiempo de espera."))
    }, 15000)
    image.onload = () => {
      window.clearTimeout(timeout)
      if (image.naturalWidth > 0) resolve()
      else reject(new Error("La URL no apunta a una imagen que se pueda leer."))
    }
    image.onerror = () => {
      window.clearTimeout(timeout)
      reject(new Error("No se pudo cargar esta imagen desde su URL."))
    }
    image.src = url
  })
}

async function storeImage(
  file: File,
  displayName = file.name,
): Promise<UploadedImage> {
  const optimizedFile = await compressImage(file)
  const extension = optimizedFile.name.split(".").pop()?.toLowerCase() || "jpg"
  const filename = `${crypto.randomUUID()}.${extension}`
  const { error } = await supabase.storage
    .from(BUCKET)
    .upload(filename, optimizedFile, {
      contentType:
        optimizedFile.type || file.type || "application/octet-stream",
      upsert: false,
    })
  if (error) throw error

  return {
    id: filename,
    name: displayName,
    url: supabase.storage.from(BUCKET).getPublicUrl(filename).data.publicUrl,
    folderId: null,
  }
}

// Builds a single self-contained HTML file: a small slideshow player with

// prev/next navigation, captions, and a play/pause button for each frame's

// voice-over. Everything (images + audio) is embedded as base64 data URLs, so

// the file works fully offline on any browser/tablet — ideal for a kiosk.

function buildInteractiveHtml(sequences: ExportSequence[]): string {
  const json = JSON.stringify(sequences).replace(/</g, "\\u003c")

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="theme-color" content="#171717" />
<title>Storyboard</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; min-height: 100%; background: #f7f7f5; color: #171717; font-family: 'Inter', 'Segoe UI', Arial, sans-serif; }
  body { -webkit-text-size-adjust: 100%; }
  #app { display: flex; flex-direction: column; min-height: 100dvh; }
  header { display: flex; align-items: center; gap: 10px; padding: max(14px, env(safe-area-inset-top)) 18px 14px; background: #171717; color: #ffffff; flex-wrap: wrap; }
  header h1 { font-family: 'Inter', 'Segoe UI', sans-serif; font-size: 18px; font-weight: 700; margin: 0; }
  .zellige { display: none; }
  .tabs { display: flex; overflow-x: auto; border-bottom: 1px solid #deded8; background: #ffffff; }
  .tab { padding: 10px 16px; font-size: 13px; font-weight: 600; color: #707070; cursor: pointer; border-bottom: 2.5px solid transparent; white-space: nowrap; }
  .tab.active { color: #171717; border-bottom-color: #171717; }
  main { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 20px; gap: 16px; }
  .stage { width: min(100%, 780px); background: #ffffff; border: 1.5px solid #deded8; border-radius: 12px; overflow: hidden; box-shadow: 0 1px 6px rgba(0,0,0,0.08); }
  .frame-counter { font-size: 12px; font-weight: 600; color: #ffffff; background: #171717; border-radius: 6px; padding: 3px 10px; display: inline-block; margin: 12px 0 0 12px; font-family: 'Inter', 'Segoe UI', sans-serif; }
  .image-wrap { position: relative; width: 100%; aspect-ratio: 16/9; background: #f7f7f5; display: flex; align-items: center; justify-content: center; }
  .movement-marker { position: absolute; left: 8px; bottom: 8px; display: flex; gap: 4px; z-index: 3; }
  .movement-marker span { width: 30px; height: 30px; border: 1px solid #deded8; border-radius: 6px; background: rgba(255,255,255,.94); color: #171717; display: grid; place-items: center; font-size: 18px; font-weight: 700; }
  .image-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .image-wrap .placeholder { color: #deded8; font-size: 13px; }
  .caption { padding: 14px 16px; font-size: 15px; font-weight: 500; border-top: 1px solid #deded8; min-height: 20px; }
  .voice-bar { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-top: 1px solid #deded8; background: #f7f7f5; }
  .voice-bar .label { font-size: 12px; color: #707070; font-weight: 500; flex: 1; }
  button.control { min-height: 44px; border: 1.5px solid #171717; background: #ffffff; color: #171717; border-radius: 8px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; font-family: 'Inter', 'Segoe UI', sans-serif; touch-action: manipulation; }
  button.control:disabled { opacity: 0.35; cursor: default; }
  button.control.primary { background: #171717; color: #ffffff; border-color: #171717; }
  .nav-row { display: flex; align-items: center; gap: 14px; width: 100%; max-width: 780px; justify-content: space-between; }
  .nav-row .spacer { flex: 1; text-align: center; font-size: 12px; color: #707070; font-weight: 600; }
  footer { text-align: center; padding: 10px 10px max(10px, env(safe-area-inset-bottom)); font-size: 11px; color: #707070; }
  @media (max-width: 520px) {
    header { padding-left: 14px; padding-right: 14px; }
    header h1 { font-size: 16px; line-height: 1.25; }
    main { justify-content: flex-start; padding: 12px; gap: 12px; }
    .stage { border-radius: 10px; }
    .caption { padding: 12px; font-size: 14px; }
    .nav-row { gap: 8px; }
    .nav-row button { flex: 1; padding-left: 8px; padding-right: 8px; }
    .nav-row .spacer { max-width: 76px; }
  }
</style>
</head>
<body>
<div id="app">
  <header>
    <h1>SB — Storyboard</h1>
  </header>
  <div class="zellige"></div>
  <div class="tabs" id="tabs"></div>
  <main>
    <div class="stage">
      <span class="frame-counter" id="frameCounter"></span>
      <div class="image-wrap" id="imageWrap"></div>
      <div class="caption" id="caption"></div>
      <div class="voice-bar">
        <span class="label" id="voiceLabel"></span>
        <button class="control primary" id="playBtn">▶ Escuchar</button>
        <audio id="audioEl" style="display:none"></audio>
      </div>
    </div>
    <div class="nav-row">
      <button class="control" id="prevBtn">← Anterior</button>
      <span class="spacer" id="seqLabel"></span>
      <button class="control" id="nextBtn">Siguiente →</button>
    </div>
  </main>
  <footer>Creado con SB Storyboard</footer>
</div>
<script>
  var DATA = ${json};
  var seqIndex = 0;
  var frameIndex = 0;

  var tabsEl = document.getElementById('tabs');
  var imageWrap = document.getElementById('imageWrap');
  var captionEl = document.getElementById('caption');
  var frameCounter = document.getElementById('frameCounter');
  var voiceLabel = document.getElementById('voiceLabel');
  var playBtn = document.getElementById('playBtn');
  var audioEl = document.getElementById('audioEl');
  var prevBtn = document.getElementById('prevBtn');
  var nextBtn = document.getElementById('nextBtn');
  var seqLabel = document.getElementById('seqLabel');

  function renderTabs() {
    tabsEl.innerHTML = '';
    DATA.forEach(function (seq, i) {
      var tab = document.createElement('div');
      tab.className = 'tab' + (i === seqIndex ? ' active' : '');
      tab.textContent = seq.name;
      tab.onclick = function () { seqIndex = i; frameIndex = 0; render(); };
      tabsEl.appendChild(tab);
    });
  }

  function render() {
    var seq = DATA[seqIndex];
    var frame = seq.frames[frameIndex];

    frameCounter.textContent = String(frameIndex + 1).padStart(2, '0') + ' / ' + seq.frames.length;
    seqLabel.textContent = seq.name;
    captionEl.textContent = frame.caption || 'Sin descripción';

    imageWrap.innerHTML = '';
    if (frame.imageDataUrl) {
      var img = document.createElement('img');
      img.src = frame.imageDataUrl;
      imageWrap.appendChild(img);
    } else {
      var ph = document.createElement('span');
      ph.className = 'placeholder';
      ph.textContent = 'Sin imagen';
      imageWrap.appendChild(ph);
    }
    if (frame.movementIds && frame.movementIds.length) {
      var markers = document.createElement('div');
      markers.className = 'movement-marker';
      frame.movementIds.forEach(function (movementId) {
        var marker = document.createElement('span');
        marker.textContent =
          movementId.indexOf('left') >= 0 ? '←' :
          movementId.indexOf('right') >= 0 ? '→' :
          movementId.indexOf('up') >= 0 ? '↑' :
          movementId.indexOf('down') >= 0 ? '↓' :
          movementId.indexOf('rotate') >= 0 ? '↻' :
          '↔';
        marker.title = movementId;
        markers.appendChild(marker);
      });
      imageWrap.appendChild(markers);
    }
    imageWrap.style.aspectRatio = frame.aspectRatio || '16 / 9';

    audioEl.pause();
    if (frame.audioDataUrl) {
      audioEl.src = frame.audioDataUrl;
      voiceLabel.textContent = 'Narración disponible';
      playBtn.disabled = false;
      playBtn.textContent = '▶ Escuchar';
    } else {
      audioEl.removeAttribute('src');
      voiceLabel.textContent = 'Sin narración para esta escena';
      playBtn.disabled = true;
      playBtn.textContent = '▶ Escuchar';
    }

    prevBtn.disabled = frameIndex === 0 && seqIndex === 0;
    nextBtn.disabled = frameIndex === seq.frames.length - 1 && seqIndex === DATA.length - 1;

    renderTabs();
  }

  playBtn.onclick = function () {
    if (audioEl.paused) {
      audioEl.play();
    } else {
      audioEl.pause();
    }
  };
  audioEl.onended = function () { playBtn.textContent = '▶ Escuchar'; };
  audioEl.onpause = function () { playBtn.textContent = '▶ Escuchar'; };
  audioEl.onplay = function () { playBtn.textContent = '⏸ Pausar'; };

  prevBtn.onclick = function () {
    if (frameIndex > 0) { frameIndex--; }
    else if (seqIndex > 0) { seqIndex--; frameIndex = DATA[seqIndex].frames.length - 1; }
    render();
  };
  nextBtn.onclick = function () {
    var seq = DATA[seqIndex];
    if (frameIndex < seq.frames.length - 1) { frameIndex++; }
    else if (seqIndex < DATA.length - 1) { seqIndex++; frameIndex = 0; }
    render();
  };

  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') nextBtn.click();
    if (e.key === 'ArrowLeft') prevBtn.click();
    if (e.key === ' ') { e.preventDefault(); if (!playBtn.disabled) playBtn.click(); }
  });

  render();
</script>
</body>
</html>`
}

// Builds a responsive board export: every scene remains visible on desktop,

// while the grid collapses to one touch-friendly card per row on smartphones.

function buildStoryboardHtml(sequences: ExportSequence[]): string {
  const json = JSON.stringify(sequences).replace(/</g, "\\u003c")

  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" /><meta name="theme-color" content="#171717" />
<title>Storyboard</title>
<style>
*{box-sizing:border-box}html,body{min-height:100%;margin:0}body{-webkit-text-size-adjust:100%;background:#f7f7f5;color:#171717;font-family:'Inter','Segoe UI',Arial,sans-serif}header{padding:max(14px,env(safe-area-inset-top)) 18px 14px;background:#171717;color:#ffffff}h1{margin:0;font:700 clamp(16px,2.5vw,21px) 'Inter','Segoe UI',sans-serif;line-height:1.25}.zellige{display:none}.tabs{display:flex;overflow-x:auto;background:#fff;border-bottom:1px solid #deded8;-webkit-overflow-scrolling:touch;scrollbar-width:none}.tabs::-webkit-scrollbar{display:none}.tab{min-height:44px;padding:10px 16px;border:0;border-bottom:3px solid transparent;background:transparent;color:#707070;font:600 13px 'Inter','Segoe UI',Arial,sans-serif;white-space:nowrap;cursor:pointer;touch-action:manipulation}.tab.active{color:#171717;border-bottom-color:#171717}main{padding:clamp(12px,2.5vw,28px)}h2{max-width:1400px;margin:0 auto 14px;font:700 18px 'Inter','Segoe UI',sans-serif}.board{max-width:1400px;margin:auto;display:grid;grid-template-columns:repeat(auto-fit,minmax(245px,1fr));gap:14px;align-items:start}.card{min-width:0;overflow:hidden;background:#fff;border:1.5px solid #deded8;border-radius:10px;box-shadow:0 1px 5px rgba(0,0,0,.08)}.card-top{padding:6px 8px;border-bottom:1px solid #deded8}.number{display:inline-block;padding:2px 7px;border-radius:5px;background:#171717;color:#fff;font:700 12px 'Inter','Segoe UI',sans-serif}.image{position:relative;display:flex;align-items:center;justify-content:center;width:100%;aspect-ratio:16/9;background:#f7f7f5;color:#707070;font-size:13px}.image img{display:block;width:100%;height:100%;object-fit:cover}.movement-marker{position:absolute;left:8px;bottom:8px;display:flex;gap:4px}.movement-marker span{width:30px;height:30px;border:1px solid #deded8;border-radius:6px;background:rgba(255,255,255,.94);color:#171717;display:grid;place-items:center;font-size:18px;font-weight:700}.caption{min-height:45px;padding:10px;border-top:1px solid #deded8;font-size:13px;line-height:1.4;overflow-wrap:anywhere}.voice{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 10px;border-top:1px solid #deded8;background:#f7f7f5;color:#707070;font-size:11px}.voice button{min-height:44px;padding:8px 12px;border:1.5px solid #171717;border-radius:7px;background:#171717;color:#fff;font:600 12px 'Inter','Segoe UI',sans-serif;cursor:pointer;touch-action:manipulation}footer{padding:10px;text-align:center;color:#707070;font-size:11px;padding-bottom:max(10px,env(safe-area-inset-bottom))}@media(max-width:520px){header{padding-left:14px;padding-right:14px}main{padding:12px}.board{grid-template-columns:1fr;gap:12px}.card{border-radius:9px}.caption{font-size:14px;padding:12px}.voice{padding:10px 12px}.voice button{flex:0 0 auto}}
</style></head><body><header><h1>SB — Storyboard</h1></header><div class="zellige"></div><nav class="tabs" id="tabs"></nav><main><h2 id="heading"></h2><section class="board" id="board" aria-label="Storyboard"></section></main><footer>Creado con SB Storyboard</footer>
<script>
var DATA=${json},seqIndex=0,activeAudio=null,activeButton=null;
var tabs=document.getElementById('tabs'),heading=document.getElementById('heading'),board=document.getElementById('board');
function stopAudio(){if(activeAudio)activeAudio.pause();if(activeButton)activeButton.textContent='▶ Escuchar';activeAudio=null;activeButton=null}
function renderTabs(){tabs.innerHTML='';DATA.forEach(function(seq,i){var tab=document.createElement('button');tab.className='tab'+(i===seqIndex?' active':'');tab.textContent=seq.name;tab.onclick=function(){stopAudio();seqIndex=i;render()};tabs.appendChild(tab)})}
function render(){var seq=DATA[seqIndex];heading.textContent=seq.name;board.innerHTML='';seq.frames.forEach(function(frame,index){var card=document.createElement('article');card.className='card';var top=document.createElement('div');top.className='card-top';var number=document.createElement('span');number.className='number';number.textContent=String(index+1).padStart(2,'0');top.appendChild(number);var image=document.createElement('div');image.className='image';image.style.aspectRatio=frame.aspectRatio||'16 / 9';if(frame.imageDataUrl){var img=document.createElement('img');img.src=frame.imageDataUrl;img.alt='Escena '+(index+1);image.appendChild(img)}else image.textContent='Sin imagen';if(frame.movementIds&&frame.movementIds.length){var markers=document.createElement('div');markers.className='movement-marker';frame.movementIds.forEach(function(movementId){var marker=document.createElement('span');marker.textContent=movementId.indexOf('left')>=0?'←':movementId.indexOf('right')>=0?'→':movementId.indexOf('up')>=0?'↑':movementId.indexOf('down')>=0?'↓':movementId.indexOf('rotate')>=0?'↻':'↔';marker.title=movementId;markers.appendChild(marker)});image.appendChild(markers)}var caption=document.createElement('div');caption.className='caption';caption.textContent=frame.caption||'Sin descripción';var voice=document.createElement('div');voice.className='voice';if(frame.audioDataUrl){var label=document.createElement('span');label.textContent='Narración disponible';var button=document.createElement('button');button.textContent='▶ Escuchar';var audio=new Audio(frame.audioDataUrl);button.onclick=function(){if(activeAudio===audio&&!audio.paused){stopAudio();return}stopAudio();activeAudio=audio;activeButton=button;audio.play();button.textContent='⏸ Pausar'};audio.onended=stopAudio;audio.onpause=function(){if(activeAudio===audio)stopAudio()};voice.appendChild(label);voice.appendChild(button)}else voice.textContent='Sin narración para esta escena';card.appendChild(top);card.appendChild(image);card.appendChild(caption);card.appendChild(voice);board.appendChild(card)});renderTabs()}
render();
</script></body></html>`
}

// Tracks viewport width so the layout can respond to phone / tablet / desktop sizes

function ArrowGlyph({
  arrow,
  size = 34,
  color = "currentColor",
}: {
  arrow: ArrowDefinition
  size?: number
  color?: string
}) {
  const rotation = arrow.rotation ?? 0
  const transform = `rotate(${rotation} 24 24)`

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
    >
      {arrow.kind === "horizontal" && (
        <g transform={transform}>
          <path d="M8 24H38" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M30 16L38 24L30 32" stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {arrow.kind === "vertical" && (
        <g transform={transform}>
          <path d="M8 24H38" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M30 16L38 24L30 32" stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {arrow.kind === "diagonal" && (
        <g transform={transform}>
          <path d="M8 24H38" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M30 16L38 24L30 32" stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {arrow.kind === "pair" && (
        <g transform={transform}>
          <path d="M8 18H40M8 30H40" stroke={color} strokeWidth="3" strokeLinecap="round" />
          <path d="M32 10L40 18L32 26M16 22L8 30L16 38" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {arrow.kind === "curve" && (
        <g transform={transform}>
          <path d="M8 38C14 18 22 10 40 10" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M32 4L40 10L32 16" stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {arrow.kind === "arc" && (
        <g transform={transform}>
          <path d="M38 34C24 38 10 28 10 14" stroke={color} strokeWidth="3.5" strokeLinecap="round" />
          <path d="M4 18L10 14L15 20" stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
    </svg>
  )
}

function useViewportWidth() {
  const [width, setWidth] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  )

  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)

    window.addEventListener("resize", onResize)

    return () => window.removeEventListener("resize", onResize)
  }, [])

  return width
}

// Voice recorder hook per frame

function useRecorder(
  frameId: string,
  onSave: (frameId: string, url: string) => void,
) {
  const [recording, setRecording] = useState(false)

  const [permissionDenied, setPermissionDenied] = useState(false)

  const mediaRef = useRef<MediaRecorder | null>(null)

  const chunksRef = useRef<Blob[]>([])

  const streamRef = useRef<MediaStream | null>(null)

  const start = async () => {
    setPermissionDenied(false)

    chunksRef.current = []

    let stream: MediaStream

    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setPermissionDenied(true)

      return
    }

    streamRef.current = stream

    // Chromium browsers generally record Opus/WebM, while Safari commonly

    // supports MP4/AAC. Pick a format the current device explicitly supports

    // so the embedded audio in the exported HTML is playable on that device.

    const preferredTypes = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"]

    const mimeType = preferredTypes.find((type) =>
      MediaRecorder.isTypeSupported(type),
    )

    const recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream)

    mediaRef.current = recorder

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data)
    }

    recorder.onstop = () => {
      const blob = new Blob(chunksRef.current, {
        type: recorder.mimeType || mimeType || "audio/webm",
      })

      const url = URL.createObjectURL(blob)

      onSave(frameId, url)

      streamRef.current?.getTracks().forEach((t) => t.stop())
    }

    recorder.start()

    setRecording(true)
  }

  const stop = () => {
    mediaRef.current?.stop()

    setRecording(false)
  }

  return { recording, start, stop, permissionDenied }
}

function FrameVoiceOver({
  frame,

  onSave,

  onDelete,
}: {
  frame: StoryFrame

  onSave: (id: string, url: string) => void

  onDelete: (id: string) => void
}) {
  const { recording, start, stop, permissionDenied } = useRecorder(
    frame.id,
    onSave,
  )

  const [playing, setPlaying] = useState(false)

  const audioRef = useRef<HTMLAudioElement | null>(null)

  const [open, setOpen] = useState(false)

  const play = () => {
    if (!frame.voiceOverUrl) return

    const audio = new Audio(frame.voiceOverUrl)

    audioRef.current = audio

    setPlaying(true)

    audio.play()

    audio.onended = () => setPlaying(false)
  }

  const stopPlay = () => {
    audioRef.current?.pause()

    setPlaying(false)
  }

  const iconBtn = (
    label: string,
    onClick: () => void,
    active = false,
    danger = false,
  ) => (
    <button
      onClick={onClick}
      className={recording && label.startsWith("⏹") ? "record-pulse" : ""}
      style={{
        background: danger ? "transparent" : active ? C.gold : "transparent",

        border: `1.5px solid ${danger ? C.blueDark : C.ink}`,

        borderRadius: 7,

        color: danger ? C.blueDark : active ? "#ffffff" : C.ink,

        fontSize: 11,

        fontWeight: 600,

        padding: "4px 9px",

        cursor: "pointer",

        fontFamily: sans,

        whiteSpace: "nowrap" as const,

        transition: "all 0.12s",
      }}
    >
      {label}
    </button>
  )

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 5,
        padding: "6px 8px",
        borderTop: `1px solid ${C.border}`,
        background: C.surface,
        flexWrap: "wrap" as const,
      }}
    >
      <span
        style={{
          fontSize: 11,
          color: C.inkDim,
          fontFamily: sans,
          fontWeight: 500,
          flex: 1,
        }}
      >
        {frame.voiceOverUrl ? "Narración grabada" : "Narración"}
      </span>
      {!open && !frame.voiceOverUrl && (
        <button
          onClick={() => setOpen(true)}
          style={{
            background: "transparent",
            border: `1.5px dashed ${C.blue}`,
            borderRadius: 7,
            color: C.blueDark,
            fontSize: 11,
            fontWeight: 600,
            padding: "4px 10px",
            cursor: "pointer",
            fontFamily: sans,
            transition: "all 0.12s",
          }}
        >
          + Agregar
        </button>
      )}
      {(open || frame.voiceOverUrl) && (
        <div
          style={{
            display: "flex",
            gap: 5,
            alignItems: "center",
            flexWrap: "wrap" as const,
          }}
        >
          {permissionDenied && (
            <span
              style={{
                fontSize: 10,
                color: C.blueDark,
                fontFamily: sans,
                fontWeight: 600,
              }}
            >
              Micrófono denegado
            </span>
          )}
          {!frame.voiceOverUrl && !recording && iconBtn("Grabar", start)}
          {recording && iconBtn("Detener", stop, true)}
          {frame.voiceOverUrl && !playing && iconBtn("Escuchar", play)}
          {playing && iconBtn("Pausar", stopPlay, true)}
          {frame.voiceOverUrl &&
            iconBtn(
              "✕",
              () => {
                onDelete(frame.id)
                setOpen(false)
              },
              false,
              true,
            )}
        </div>
      )}
    </div>
  )
}

function PublicStoryboard({ manifestPath }: { manifestPath: string }) {
  const [manifest, setManifest] = useState<PublicStoryboardManifest | null>(
    null,
  )

  const [error, setError] = useState<string | null>(null)

  const [activeSequence, setActiveSequence] = useState(0)

  const [playingAudio, setPlayingAudio] = useState<HTMLAudioElement | null>(
    null,
  )

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      if (
        !manifestPath.startsWith(PUBLIC_STORYBOARD_PREFIX) ||
        manifestPath.includes("..")
      ) {
        setError("Enlace de storyboard no válido.")

        return
      }

      const url = new URL(
        supabase.storage.from(BUCKET).getPublicUrl(manifestPath).data.publicUrl,
      )
      url.searchParams.set("updated", String(Date.now()))

      const response = await fetch(url, { cache: "no-store" })

      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const data = (await response.json()) as PublicStoryboardManifest

      if (!cancelled) setManifest(data)
    }

    load().catch((err) => {
      console.error("No se pudo cargar el storyboard público", err)

      if (!cancelled) setError("Este storyboard no está disponible.")
    })

    return () => {
      cancelled = true
    }
  }, [manifestPath])

  useEffect(() => () => playingAudio?.pause(), [playingAudio])

  if (error) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          color: C.ink,
          fontFamily: sans,
        }}
      >
        {error}
      </div>
    )
  }

  if (!manifest) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          color: C.inkDim,
          fontFamily: sans,
        }}
      >
        Cargando el storyboard…
      </div>
    )
  }

  const sequence = manifest.sequences[activeSequence]

  const stopAudio = () => {
    playingAudio?.pause()

    setPlayingAudio(null)
  }

  return (
    <div className="public-storyboard">
      <header className="public-storyboard-header">
        <div
          className="public-storyboard-logo"
          aria-label="Storyboard"
          style={{
            display: "grid",
            placeItems: "center",
            background: "#ffffff",
            color: "#171717",
            fontWeight: 800,
            fontSize: 16,
            letterSpacing: "-0.04em",
          }}
        >
          SB
        </div>
        <h1>Storyboard</h1>
        <button
          onClick={() =>
            window.location.assign(
              `${window.location.pathname}?editStoryboard=${encodeURIComponent(manifestPath)}`,
            )
          }
          style={{
            minHeight: 44,
            flexShrink: 0,
            border: "1.5px solid #ffffff",
            borderRadius: 8,
            padding: "8px 14px",
            background: "transparent",
            color: "#ffffff",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          Editar
        </button>
      </header>
      <div className="zellige-strip" />
      <nav className="public-storyboard-tabs" aria-label="Secuencias">
        {manifest.sequences.map((item, index) => (
          <button
            key={`${item.name}-${index}`}
            className={index === activeSequence ? "active" : ""}
            onClick={() => {
              stopAudio()
              setActiveSequence(index)
            }}
          >
            {item.name}
          </button>
        ))}
      </nav>
      <main className="public-storyboard-main">
        <h2>{sequence?.name}</h2>
        <section className="public-storyboard-board" aria-label="Storyboard">
          {sequence?.frames.map((frame, index) => (
            <article
              className="public-storyboard-card"
              key={`${index}-${frame.caption}`}
            >
              <div className="public-storyboard-number">
                <span>{String(index + 1).padStart(2, "0")}</span>
              </div>
              <div
                className="public-storyboard-image"
                style={{
                  position: "relative",
                  aspectRatio:
                    frame.aspectRatio ?? DEFAULT_SCENE_ASPECT_RATIO,
                }}
              >
                {frame.movementIds?.map((movementId) => {
                  const arrow = ARROW_BANK.find((item) => item.id === movementId)
                  return arrow ? (
                    <span
                      key={movementId}
                      title={arrow.label}
                      style={{
                        position: "absolute",
                        left: 8 + (frame.movementIds?.indexOf(movementId) ?? 0) * 34,
                        bottom: 8,
                        zIndex: 2,
                        width: 30,
                        height: 30,
                        borderRadius: 6,
                        background: "rgba(255,255,255,0.92)",
                        border: "1px solid #deded8",
                        color: "#171717",
                        display: "grid",
                        placeItems: "center",
                      }}
                    >
                      <ArrowGlyph arrow={arrow} size={24} />
                    </span>
                  ) : null
                })}
                {frame.imageUrl ? (
                  <img
                    src={frame.imageUrl}
                    alt={`Escena ${index + 1}`}
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <span>Sin imagen</span>
                )}
              </div>
              <div className="public-storyboard-caption">
                {frame.caption || "Sin descripción"}
              </div>
              <div className="public-storyboard-voice">
                <span>
                  {frame.audioUrl
                    ? "Narración disponible"
                    : "Sin narración para esta escena"}
                </span>
                {frame.audioUrl && (
                  <button
                    onClick={() => {
                      const audioUrl = frame.audioUrl
                      if (!audioUrl) return
                      if (
                        playingAudio?.src === audioUrl &&
                        !playingAudio.paused
                      ) {
                        stopAudio()

                        return
                      }

                      stopAudio()

                      const audio = new Audio(audioUrl)

                      setPlayingAudio(audio)

                      audio.onended = () => setPlayingAudio(null)

                      void audio.play()
                    }}
                  >
                    {playingAudio?.src === frame.audioUrl &&
                    !playingAudio.paused
                      ? "Pausar"
                      : "Escuchar"}
                  </button>
                )}
              </div>
            </article>
          ))}
        </section>
      </main>
      <footer className="public-storyboard-footer">
        Storyboard creado con SB
      </footer>
    </div>
  )
}

function App({ editManifestPath }: { editManifestPath: string | null }) {
  const [images, setImages] = useState<UploadedImage[]>([])

  const [folders, setFolders] = useState<Folder[]>([])

  const [sequences, setSequences] = useState<Sequence[]>(() => [
    makeSequence("Secuencia 1"),
  ])

  const [activeSeqId, setActiveSeqId] = useState<string>(() => "")

  const [draggingImageId, setDraggingImageId] = useState<string | null>(null)

  const [overFrameId, setOverFrameId] = useState<string | null>(null)

  const [draggingFrameId, setDraggingFrameId] = useState<string | null>(null)

  const [draggingArrowId, setDraggingArrowId] = useState<string | null>(null)

  const [overFolderId, setOverFolderId] = useState<string | null>(null)

  const [targetFolderId, setTargetFolderId] = useState<string | null>(null)

  const [uploading, setUploading] = useState(false)

  const [editingTabId, setEditingTabId] = useState<string | null>(null)

  const [editingTabName, setEditingTabName] = useState("")

  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)

  const [editingFolderName, setEditingFolderName] = useState("")

  const [assigningImageId, setAssigningImageId] = useState<string | null>(null)

  const [exportingAll, setExportingAll] = useState(false)

  const [exportingHtml, setExportingHtml] = useState(false)

  const [interactiveHtmlUrl, setInteractiveHtmlUrl] = useState<string | null>(
    null,
  )

  const [publishDialogOpen, setPublishDialogOpen] = useState(false)

  const [linkCopied, setLinkCopied] = useState(false)

  const [linkCopyError, setLinkCopyError] = useState<string | null>(null)

  const [modificationsEnabled, setModificationsEnabled] =
    useState<boolean | null>(null)

  const [modificationsError, setModificationsError] = useState<string | null>(
    null,
  )

  const [settingsOpen, setSettingsOpen] = useState(false)

  const [adminPasscode, setAdminPasscode] = useState("")

  const [settingsUnlocked, setSettingsUnlocked] = useState(false)

  const [settingsBusy, setSettingsBusy] = useState(false)

  const [libraryLoaded, setLibraryLoaded] = useState(false)

  const [editLoading, setEditLoading] = useState(Boolean(editManifestPath))

  const [editLoadError, setEditLoadError] = useState<string | null>(null)

  const [imageUrlDialogOpen, setImageUrlDialogOpen] = useState(false)

  const [imageUrlInput, setImageUrlInput] = useState("")

  const [imageUrlError, setImageUrlError] = useState<string | null>(null)

  const [imageImportMenuOpen, setImageImportMenuOpen] = useState(false)

  const [addSceneMenuOpen, setAddSceneMenuOpen] = useState(false)

  const addSceneMenuRef = useRef<HTMLDivElement>(null)

  const [cropImage, setCropImage] = useState<UploadedImage | null>(null)

  const [cropTargetFrameId, setCropTargetFrameId] = useState<string | null>(null)

  const [cropAspectRatio, setCropAspectRatio] =
    useState<SceneAspectRatio>(DEFAULT_SCENE_ASPECT_RATIO)

  const [cropImageDimensions, setCropImageDimensions] = useState<{
    width: number
    height: number
  } | null>(null)

  const [cropSelection, setCropSelection] = useState<CropSelection>({
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  })

  const [cropZoom, setCropZoom] = useState(1)

  const [cropSaving, setCropSaving] = useState(false)

  const [cropError, setCropError] = useState<string | null>(null)

  const cropPreviewRef = useRef<HTMLDivElement>(null)

  const cropGestureRef = useRef<CropGesture | null>(null)

  const [selectedImageId, setSelectedImageId] = useState<string | null>(null)

  const [dragPreview, setDragPreview] = useState<UploadedImage | null>(null)

  const [mobileFolderId, setMobileFolderId] = useState<string>("all")

  const fileInputRef = useRef<HTMLInputElement>(null)

  const tabInputRef = useRef<HTMLInputElement>(null)

  const folderInputRef = useRef<HTMLInputElement>(null)

  // Every folder action writes the same manifest. Queue those writes so an

  // earlier "empty folder" request cannot finish last and erase a later image

  // assignment from the JSON file.

  const libraryWriteQueueRef = useRef<Promise<void>>(Promise.resolve())

  const editLoadedRef = useRef(false)

  const frameElRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const ghostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!addSceneMenuOpen) return

    const closeMenu = (event: PointerEvent) => {
      if (!addSceneMenuRef.current?.contains(event.target as Node)) {
        setAddSceneMenuOpen(false)
      }
    }

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAddSceneMenuOpen(false)
    }

    document.addEventListener("pointerdown", closeMenu)
    document.addEventListener("keydown", closeOnEscape)

    return () => {
      document.removeEventListener("pointerdown", closeMenu)
      document.removeEventListener("keydown", closeOnEscape)
    }
  }, [addSceneMenuOpen])

  const dragStateRef = useRef<{
    imageId: string

    pointerId: number

    startX: number

    startY: number

    lastX: number

    lastY: number

    dragging: boolean
  } | null>(null)

  const width = useViewportWidth()

  const isCompact = width < 1024 // tablets AND phones: library + storyboard both always visible

  const isPhone = width < 700 // phones get a bottom filmstrip instead of a side column

  const frameCols = isPhone ? (width < 480 ? 1 : 2) : isCompact ? 2 : 3

  const activeSeq = sequences.find((s) => s.id === activeSeqId) ?? sequences[0]

  const unlockSettings = async () => {
    if (modificationsEnabled === null || !adminPasscode.trim()) return

    setSettingsBusy(true)

    setModificationsError(null)

    try {
      const enabled = await requestModificationsSetting(
        adminPasscode,
        modificationsEnabled,
      )

      setModificationsEnabled(enabled)

      setSettingsUnlocked(true)
    } catch (error) {
      console.error(
        "No se pudo desbloquear el ajuste",
        error,
      )

      setModificationsError(
        error instanceof Error
          ? error.message
          : "No se pudo verificar el código.",
      )
    } finally {
      setSettingsBusy(false)
    }
  }

  const updateModificationsSetting = async (enabled: boolean) => {
    setSettingsBusy(true)

    setModificationsError(null)

    try {
      const savedValue = await requestModificationsSetting(
        adminPasscode,
        enabled,
      )

      setModificationsEnabled(savedValue)
    } catch (error) {
      console.error(
        "No se pudo guardar el ajuste",
        error,
      )

      setModificationsError(
        error instanceof Error
          ? error.message
          : "No se pudo guardar el ajuste.",
      )
    } finally {
      setSettingsBusy(false)
    }
  }

  const persistLibrary = useCallback(
    (nextFolders: Folder[], nextImages: UploadedImage[]) => {
      const manifest: LibraryManifest = {
        version: 1,

        folders: nextFolders.map(({ id, name }) => ({ id, name })),

        imageFolderIds: Object.fromEntries(
          nextImages

            .filter(
              (image): image is UploadedImage & { folderId: string } =>
                image.folderId !== null,
            )

            .map((image) => [image.id, image.folderId]),
        ),

        remoteImages: Object.fromEntries(
          nextImages

            .filter((image) => image.id.startsWith("remote-"))

            .map((image) => [image.id, { url: image.url, name: image.name }]),
        ),
      }

      // Capture this exact state now, then upload it after all previously queued

      // saves. This preserves assignments even when the user acts quickly.

      libraryWriteQueueRef.current = libraryWriteQueueRef.current

        .catch((err) =>
          console.warn("Échec d'un enregistrement précédent", err),
        )

        .then(async () => {
          const { error } = await supabase.storage.from(BUCKET).upload(
            FOLDERS_MANIFEST,

            new Blob([JSON.stringify(manifest)], { type: "application/json" }),

            { contentType: "application/json", upsert: true },
          )

          if (error) throw error
        })

        .catch((err) =>
          console.warn("No se pudo guardar la biblioteca", err),
        )

      return libraryWriteQueueRef.current
    },
    [],
  )

  useEffect(() => {
    if (sequences.length > 0) {
      setActiveSeqId((id) =>
        sequences.find((s) => s.id === id) ? id : sequences[0].id,
      )
    }
  }, [sequences])

  useEffect(() => {
    let cancelled = false

    requestModificationsSetting()

      .then((enabled) => {
        if (!cancelled) {
          setModificationsEnabled(enabled)

          setModificationsError(null)
        }
      })

      .catch((error: unknown) => {
        console.error(
          "No se pudo cargar el ajuste",
          error,
        )

        if (!cancelled)
          setModificationsError(
            "No se pudo cargar el ajuste compartido. Inténtalo de nuevo.",
          )
      })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let cancelled = false

    const refreshSetting = () => {
      requestModificationsSetting()

        .then((enabled) => {
          if (!cancelled) {
            setModificationsEnabled(enabled)

            setModificationsError(null)
          }
        })

        .catch((error: unknown) => {
          console.error(
            "No se pudo actualizar el ajuste compartido",
            error,
          )

          if (!cancelled)
            setModificationsError(
              "No se pudo actualizar el ajuste compartido.",
            )
        })
    }

    const interval = window.setInterval(refreshSetting, 15000)

    window.addEventListener("focus", refreshSetting)

    return () => {
      cancelled = true

      window.clearInterval(interval)

      window.removeEventListener("focus", refreshSetting)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const storage = supabase.storage.from(BUCKET)
      const savedFoldersPromise = storage.download(FOLDERS_MANIFEST)
      const storedImages: UploadedImage[] = []
      const pageSize = 100
      let offset = 0

      while (true) {
        const { data, error } = await storage.list("", {
          limit: pageSize,
          offset,
          sortBy: { column: "created_at", order: "asc" },
        })
        if (error) throw error

        for (const entry of data ?? []) {
          if (!entry.id || entry.name === FOLDERS_MANIFEST) continue
          storedImages.push({
            id: entry.name,
            name: entry.name,
            url: storage.getPublicUrl(entry.name).data.publicUrl,
            folderId: null,
          })
        }

        if (!data || data.length < pageSize) break
        offset += pageSize
      }

      const savedFolders = await savedFoldersPromise

      let restoredFolders: Folder[] = []

      let imageFolderIds: Record<string, string> = {}

      let remoteImages: LibraryManifest["remoteImages"] = {}

      if (savedFolders.data) {
        try {
          const parsed = JSON.parse(
            await savedFolders.data.text(),
          ) as LibraryManifest | Folder[]

          if (Array.isArray(parsed)) {
            // Supports the short-lived first manifest format as well.

            restoredFolders = parsed

              .filter(
                (folder) =>
                  typeof folder?.id === "string" &&
                  typeof folder?.name === "string",
              )

              .map((folder) => ({ ...folder, collapsed: false }))
          } else if (parsed && Array.isArray(parsed.folders)) {
            restoredFolders = parsed.folders

              .filter(
                (folder) =>
                  typeof folder?.id === "string" &&
                  typeof folder?.name === "string",
              )

              .map((folder) => ({ ...folder, collapsed: false }))

            imageFolderIds =
              parsed.imageFolderIds && typeof parsed.imageFolderIds === "object"
                ? parsed.imageFolderIds
                : {}

            remoteImages =
              parsed.remoteImages && typeof parsed.remoteImages === "object"
                ? parsed.remoteImages
                : {}
          }
        } catch (err) {
          console.warn("El archivo de carpetas no se puede leer", err)
        }
      }

      if (cancelled) return

      setFolders(restoredFolders)

      const validFolderIds = new Set(restoredFolders.map((folder) => folder.id))

      const imagesWithFolders = storedImages.map((image) => ({
        ...image,
        folderId: validFolderIds.has(imageFolderIds[image.id])
          ? imageFolderIds[image.id]
          : null,
      }))

      const restoredRemoteImages = Object.entries(remoteImages)

        .filter(
          ([, image]) =>
            typeof image?.url === "string" && typeof image?.name === "string",
        )

        .map(([id, image]) => ({
          id,

          name: image.name,

          url: image.url,

          folderId: validFolderIds.has(imageFolderIds[id])
            ? imageFolderIds[id]
            : null,
        }))

      setImages([...imagesWithFolders, ...restoredRemoteImages])

      setLibraryLoaded(true)
    })().catch((error: unknown) => {
      console.error("No se pudo cargar la biblioteca de imágenes", error)

      if (!cancelled) {
        setModificationsError(
          "No se pudo cargar la biblioteca. Recarga la página e inténtalo de nuevo.",
        )

        setLibraryLoaded(true)

        setEditLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!editManifestPath || !libraryLoaded || editLoadedRef.current) return

    let cancelled = false

    const loadStoryboardForEditing = async () => {
      if (
        !editManifestPath.startsWith(PUBLIC_STORYBOARD_PREFIX) ||
        editManifestPath.includes("..")
      ) {
        throw new Error("Enlace de storyboard no válido.")
      }

      const manifestUrl = new URL(
        supabase.storage.from(BUCKET).getPublicUrl(editManifestPath).data
          .publicUrl,
      )
      manifestUrl.searchParams.set("updated", String(Date.now()))
      const response = await fetch(manifestUrl, { cache: "no-store" })
      if (!response.ok) {
        throw new Error(
          `No se pudo cargar el storyboard (${response.status}).`,
        )
      }

      const manifest = (await response.json()) as PublicStoryboardManifest

      if (
        manifest.version !== 1 ||
        !Array.isArray(manifest.sequences) ||
        manifest.sequences.length === 0
      ) {
        throw new Error("El storyboard no contiene ninguna secuencia válida.")
      }

      const editorImages = [...images]

      const editorSequences: Sequence[] = manifest.sequences.map(
        (sequence, sequenceIndex) => ({
          id: `public-seq-${sequenceIndex}-${crypto.randomUUID()}`,

          name: sequence.name,

          frames: sequence.frames.map((frame, frameIndex) => {
            let image = frame.imageUrl
              ? editorImages.find((item) => item.url === frame.imageUrl)
              : undefined

            if (frame.imageUrl && !image) {
              image = {
                id: `remote-${crypto.randomUUID()}`,

                name: `Imagen de la escena ${frameIndex + 1}`,

                url: frame.imageUrl,

                folderId: null,
              }

              editorImages.push(image)
            }

            return {
              id: `public-frame-${sequenceIndex}-${frameIndex}-${crypto.randomUUID()}`,

              imageId: image?.id ?? null,

              caption: frame.caption,

              aspectRatio: frame.aspectRatio ?? DEFAULT_SCENE_ASPECT_RATIO,

              movementIds: Array.isArray(frame.movementIds)
                ? frame.movementIds
                : [],

              voiceOverUrl: frame.audioUrl,
            }
          }),
        }),
      )

      if (cancelled) return

      editLoadedRef.current = true

      setImages(editorImages)

      setSequences(editorSequences)

      setActiveSeqId(editorSequences[0].id)

      setInteractiveHtmlUrl(
        `${window.location.origin}${window.location.pathname}?storyboard=${encodeURIComponent(editManifestPath)}`,
      )

      setEditLoading(false)
    }

    loadStoryboardForEditing().catch((error: unknown) => {
      console.error("No se pudo cargar el storyboard para editar", error)

      if (!cancelled) {
        setEditLoadError(
          "No se pudo cargar este storyboard para editarlo.",
        )

        setEditLoading(false)
      }
    })

    return () => {
      cancelled = true
    }
  }, [editManifestPath, images, libraryLoaded])

  // Positions the drag ghost immediately once it appears, using the last known

  // pointer coordinates — avoids a one-frame flash at the top-left corner.

  useEffect(() => {
    if (dragPreview && ghostRef.current && dragStateRef.current) {
      ghostRef.current.style.left = `${dragStateRef.current.lastX}px`

      ghostRef.current.style.top = `${dragStateRef.current.lastY}px`
    }
  }, [dragPreview])

  const handleUpload = useCallback(async (
    files: FileList | null,
    folderId: string | null = null,
  ) => {
    if (!files) return

    setUploading(true)

    const addedImages: UploadedImage[] = []
    try {
      for (const file of Array.from(files).filter((f) =>
        f.type.startsWith("image/"),
      )) {
        const storedImage = await storeImage(file)
        addedImages.push(folderId ? { ...storedImage, folderId } : storedImage)
      }
    } catch (error) {
      console.error("No se pudieron importar las imágenes", error)

      window.alert(
        `Algunas imágenes no pudieron importarse: ${
          error instanceof Error ? error.message : "erreur inconnue"
        }`,
      )
    } finally {
      if (addedImages.length > 0) {
        setImages((prev) => {
          const nextImages = [...prev, ...addedImages]
          void persistLibrary(folders, nextImages)
          return nextImages
        })
      }
      setTargetFolderId(null)
      setUploading(false)
    }
  }, [folders, persistLibrary])

  const addImageFromUrl = async () => {
    let parsedUrl: URL

    try {
      parsedUrl = new URL(imageUrlInput.trim())
    } catch {
      setImageUrlError("Introduce una URL de imagen válida.")

      return
    }

    if (
      (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") ||
      parsedUrl.username ||
      parsedUrl.password
    ) {
      setImageUrlError(
        "Introduce una URL pública que comience por http:// o https://.",
      )

      return
    }

    parsedUrl.hash = ""
    const imageUrl = parsedUrl.href
    setUploading(true)
    setImageUrlError(null)
    try {
      await waitForImage(imageUrl)
      const filename = decodeURIComponent(
        parsedUrl.pathname.split("/").pop() ?? "",
      ).trim()
      const remoteImage: UploadedImage = {
        id: `remote-${crypto.randomUUID()}`,
        name: filename || parsedUrl.hostname,
        url: imageUrl,
        folderId: null,
      }

      let nextImages = [...images, remoteImage]
      setImages(nextImages)
      void persistLibrary(folders, nextImages)

      try {
        const response = await fetch(imageUrl)
        if (response.ok && response.type !== "opaque") {
          const blob = await response.blob()
          if (blob.type.startsWith("image/")) {
            const sourceFile = new File([blob], remoteImage.name, {
              type: blob.type,
            })
            const storedImage = await storeImage(sourceFile, remoteImage.name)
            nextImages = nextImages.map((image) =>
              image.id === remoteImage.id ? storedImage : image,
            )
            setImages(nextImages)
            void persistLibrary(folders, nextImages)
          }
        }
      } catch (error) {
        console.info(
          "La imagen seguirá vinculada a su URL original (el servidor remoto no permite la importación directa).",
          error,
        )
      }

      setImageUrlInput("")
      setImageUrlDialogOpen(false)
    } catch (error) {
      console.error("No se pudo agregar la imagen mediante URL", error)
      setImageUrlError(
        error instanceof Error
          ? error.message
          : "No se pudo cargar esta imagen.",
      )
    } finally {
      setUploading(false)
    }
  }

  const openImageCropper = (
    image: UploadedImage,
    targetFrameId: string | null = null,
    aspectRatio: SceneAspectRatio = DEFAULT_SCENE_ASPECT_RATIO,
  ) => {
    if (uploading || cropSaving) return
    setCropImage(image)
    setCropTargetFrameId(targetFrameId)
    setCropAspectRatio(aspectRatio)
    setCropImageDimensions(null)
    setCropSelection({ x: 0, y: 0, width: 1, height: 1 })
    setCropZoom(1)
    setCropError(null)
  }

  const beginCropGesture = (
    event: ReactPointerEvent<HTMLElement>,
    mode: CropGesture["mode"],
  ) => {
    if (!cropImageDimensions || !cropPreviewRef.current || cropSaving) return
    event.preventDefault()
    event.stopPropagation()

    const preview = cropPreviewRef.current
    const containerBounds = preview.getBoundingClientRect()
    const imageBounds = getCropImageBounds(
      containerBounds,
      cropImageDimensions.width,
      cropImageDimensions.height,
      cropZoom,
    )
    cropGestureRef.current = {
      pointerId: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      selection: cropSelection,
      imageBounds,
      containerBounds,
      minWidth: Math.min(1, 24 / containerBounds.width),
      minHeight: Math.min(1, 24 / containerBounds.height),
      aspectRatio: cropTargetFrameId
        ? getAspectRatioValue(cropAspectRatio)
        : null,
    }

    try {
      preview.setPointerCapture(event.pointerId)
    } catch {
      cropGestureRef.current = null
    }
  }

  const moveCropGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = cropGestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return

    const deltaX =
      (event.clientX - gesture.startX) / gesture.containerBounds.width
    const deltaY =
      (event.clientY - gesture.startY) / gesture.containerBounds.height
    const { x, y, width, height } = gesture.selection
    const minX = clamp(
      (gesture.imageBounds.left - gesture.containerBounds.left) /
        gesture.containerBounds.width,
      0,
      1,
    )
    const minY = clamp(
      (gesture.imageBounds.top - gesture.containerBounds.top) /
        gesture.containerBounds.height,
      0,
      1,
    )
    const maxX = clamp(
      (gesture.imageBounds.left +
        gesture.imageBounds.width -
        gesture.containerBounds.left) /
        gesture.containerBounds.width,
      0,
      1,
    )
    const maxY = clamp(
      (gesture.imageBounds.top +
        gesture.imageBounds.height -
        gesture.containerBounds.top) /
        gesture.containerBounds.height,
      0,
      1,
    )
    if (gesture.mode === "move") {
      setCropSelection({
        ...gesture.selection,
        x: clamp(x + deltaX, minX, maxX - width),
        y: clamp(y + deltaY, minY, maxY - height),
      })
      return
    }

    if (gesture.aspectRatio) {
      const west = gesture.mode.includes("w")
      const north = gesture.mode.includes("n")
      const anchorX = west ? x + width : x
      const anchorY = north ? y + height : y
      const horizontalChange =
        (west ? -deltaX : deltaX) * gesture.containerBounds.width
      const verticalChange =
        (north ? -deltaY : deltaY) *
        gesture.containerBounds.height *
        gesture.aspectRatio
      const change =
        Math.abs(horizontalChange) >= Math.abs(verticalChange)
          ? horizontalChange
          : verticalChange
      const maxWidth = Math.max(
        0,
        Math.min(
          (west ? anchorX - minX : maxX - anchorX) *
            gesture.containerBounds.width,
          (north ? anchorY - minY : maxY - anchorY) *
            gesture.containerBounds.height *
            gesture.aspectRatio,
        ),
      )
      const minWidth = Math.min(
        maxWidth,
        Math.max(24, 24 * gesture.aspectRatio),
      )
      const nextWidth = clamp(
        width * gesture.containerBounds.width + change,
        minWidth,
        maxWidth,
      )
      const nextWidthRatio = nextWidth / gesture.containerBounds.width
      const nextHeightRatio =
        nextWidth / gesture.aspectRatio / gesture.containerBounds.height

      setCropSelection({
        x: west ? anchorX - nextWidthRatio : anchorX,
        y: north ? anchorY - nextHeightRatio : anchorY,
        width: nextWidthRatio,
        height: nextHeightRatio,
      })
      return
    }

    let left = x
    let top = y
    let right = x + width
    let bottom = y + height

    if (gesture.mode.includes("w")) {
      left = clamp(x + deltaX, minX, right - gesture.minWidth)
    }
    if (gesture.mode.includes("e")) {
      right = clamp(x + width + deltaX, left + gesture.minWidth, maxX)
    }
    if (gesture.mode.includes("n")) {
      top = clamp(y + deltaY, minY, bottom - gesture.minHeight)
    }
    if (gesture.mode.includes("s")) {
      bottom = clamp(y + height + deltaY, top + gesture.minHeight, maxY)
    }

    setCropSelection({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    })
  }

  const endCropGesture = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (cropGestureRef.current?.pointerId === event.pointerId) {
      cropGestureRef.current = null
    }
  }

  const saveImageCrop = async () => {
    if (!cropImage || !cropImageDimensions) return

    setCropSaving(true)
    setCropError(null)
    try {
      const source = new Image()
      source.crossOrigin = "anonymous"
      source.src = cropImage.url
      try {
        await source.decode()
      } catch {
        throw new Error(
          "Esta imagen no se puede recortar desde su alojamiento. Descárgala y súbela desde tu dispositivo.",
        )
      }

      const preview = cropPreviewRef.current
      if (!preview) throw new Error("La vista previa del recorte no está disponible.")
      const containerBounds = preview.getBoundingClientRect()
      const imageBounds = getCropImageBounds(
        containerBounds,
        cropImageDimensions.width,
        cropImageDimensions.height,
        cropZoom,
      )
      const selectionLeft =
        containerBounds.left + cropSelection.x * containerBounds.width
      const selectionTop =
        containerBounds.top + cropSelection.y * containerBounds.height
      const sourceX = clamp(
        ((selectionLeft - imageBounds.left) / imageBounds.width) *
          cropImageDimensions.width,
        0,
        cropImageDimensions.width,
      )
      const sourceY = clamp(
        ((selectionTop - imageBounds.top) / imageBounds.height) *
          cropImageDimensions.height,
        0,
        cropImageDimensions.height,
      )
      const cropWidth = clamp(
        (cropSelection.width *
          containerBounds.width *
          cropImageDimensions.width) /
          imageBounds.width,
        1,
        cropImageDimensions.width - sourceX,
      )
      const cropHeight = clamp(
        (cropSelection.height *
          containerBounds.height *
          cropImageDimensions.height) /
          imageBounds.height,
        1,
        cropImageDimensions.height - sourceY,
      )
      const canvas = document.createElement("canvas")
      canvas.width = Math.max(1, Math.round(cropWidth))
      canvas.height = Math.max(
        1,
        Math.round(
          cropTargetFrameId
            ? canvas.width / getAspectRatioValue(cropAspectRatio)
            : cropHeight,
        ),
      )
      const context = canvas.getContext("2d")
      if (!context) throw new Error("No se pudo preparar el recorte.")

      context.drawImage(
        source,
        sourceX,
        sourceY,
        cropWidth,
        cropHeight,
        0,
        0,
        canvas.width,
        canvas.height,
      )
      const croppedBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/webp", WEBP_QUALITY),
      )
      if (!croppedBlob) {
        throw new Error("No se pudo generar la imagen recortada.")
      }

      const extension =
        croppedBlob.type === "image/webp"
          ? "webp"
          : croppedBlob.type === "image/png"
            ? "png"
            : "jpg"
      const baseName = cropImage.name.replace(/\.[^.]+$/, "")
      const croppedFile = new File(
        [croppedBlob],
        `${baseName}-recadre.${extension}`,
        { type: croppedBlob.type },
      )
      const storedImage = {
        ...(await storeImage(croppedFile, cropImage.name)),
        folderId: cropImage.folderId,
      }
      const nextImages = cropTargetFrameId
        ? [...images, storedImage]
        : images.map((image) =>
            image.id === cropImage.id ? storedImage : image,
          )
      const nextSequences = sequences.map((sequence) => ({
        ...sequence,
        frames: sequence.frames.map((frame) => {
          if (cropTargetFrameId) {
            return frame.id === cropTargetFrameId
              ? { ...frame, imageId: storedImage.id }
              : frame
          }

          return frame.imageId === cropImage.id
            ? { ...frame, imageId: storedImage.id }
            : frame
        }),
      }))

      setImages(nextImages)
      setSequences(nextSequences)
      setSelectedImageId((selectedId) =>
        selectedId === cropImage.id ? storedImage.id : selectedId,
      )
      await persistLibrary(folders, nextImages)
      setCropImage(null)
      setCropTargetFrameId(null)
    } catch (error) {
      console.error("No se pudo recortar la imagen", error)
      setCropError(
        error instanceof DOMException && error.name === "SecurityError"
          ? "Este sitio no permite recortar desde una URL. Descarga la imagen y súbela desde tu dispositivo."
          : error instanceof Error
            ? error.message
            : "No se pudo recortar esta imagen.",
      )
    } finally {
      setCropSaving(false)
    }
  }

  const removeImage = async (imageId: string) => {
    if (modificationsEnabled !== true) return

    const nextImages = images.filter((image) => image.id !== imageId)

    setImages(nextImages)

    void persistLibrary(folders, nextImages)

    setSequences((prev) =>
      prev.map((s) => ({
        ...s,

        frames: s.frames.map((f) =>
          f.imageId === imageId ? { ...f, imageId: null } : f,
        ),
      })),
    )

    if (!imageId.startsWith("remote-")) {
      const { error } = await supabase.storage.from(BUCKET).remove([imageId])

      if (error)
        console.error("No se pudo eliminar la imagen del almacenamiento", error)
    }
  }

  const moveImageToFolder = (imageId: string, folderId: string | null) => {
    const nextImages = images.map((image) =>
      image.id === imageId ? { ...image, folderId } : image,
    )

    setImages(nextImages)

    void persistLibrary(folders, nextImages)

    setAssigningImageId(null)
  }

  const addFolder = () => {
    const id = `folder-${Date.now()}`

    const next = [...folders, { id, name: "Nueva carpeta", collapsed: false }]

    setFolders(next)

    setMobileFolderId(id)

    void persistLibrary(next, images)

    setEditingFolderId(id)

    setEditingFolderName("Nueva carpeta")

    setTimeout(() => folderInputRef.current?.focus(), 50)
  }

  const toggleFolder = (folderId: string) =>
    setFolders((prev) =>
      prev.map((f) =>
        f.id === folderId ? { ...f, collapsed: !f.collapsed } : f,
      ),
    )

  const removeFolder = (folderId: string) => {
    const next = folders.filter((f) => f.id !== folderId)

    const nextImages = images.map((image) =>
      image.folderId === folderId ? { ...image, folderId: null } : image,
    )

    setFolders(next)

    setImages(nextImages)

    if (mobileFolderId === folderId) setMobileFolderId("all")

    void persistLibrary(next, nextImages)
  }

  const commitFolderName = () => {
    if (editingFolderId) {
      const next = folders.map((f) =>
        f.id === editingFolderId
          ? { ...f, name: editingFolderName.trim() || "Carpeta" }
          : f,
      )

      setFolders(next)

      void persistLibrary(next, images)
    }

    setEditingFolderId(null)
  }

  const addSequence = () => {
    const seq = makeSequence(`Secuencia ${sequences.length + 1}`)

    setSequences((prev) => [...prev, seq])

    setActiveSeqId(seq.id)
  }

  const removeSequence = (id: string) => {
    if (sequences.length === 1) return

    setSequences((prev) => prev.filter((s) => s.id !== id))
  }

  const commitTabName = () => {
    if (editingTabId)
      setSequences((prev) =>
        prev.map((s) =>
          s.id === editingTabId
            ? { ...s, name: editingTabName.trim() || s.name }
            : s,
        ),
      )

    setEditingTabId(null)
  }

  const updateSeqFrames = (frames: StoryFrame[]) =>
    setSequences((prev) =>
      prev.map((s) => (s.id === activeSeqId ? { ...s, frames } : s)),
    )

  const addFrame = (aspectRatio: SceneAspectRatio) => {
    updateSeqFrames([
      ...activeSeq.frames,
      makeFrame(activeSeq.frames.length, aspectRatio),
    ])
    setAddSceneMenuOpen(false)
  }

  const removeFrame = (frameId: string) =>
    updateSeqFrames(activeSeq.frames.filter((f) => f.id !== frameId))

  const clearFrame = (frameId: string) =>
    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, imageId: null } : f,
      ),
    )

  const updateCaption = (frameId: string, value: string) =>
    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, caption: value } : f,
      ),
    )

  const saveVoiceOver = (frameId: string, url: string) =>
    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, voiceOverUrl: url } : f,
      ),
    )

  const deleteVoiceOver = (frameId: string) =>
    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, voiceOverUrl: null } : f,
      ),
    )

  // Desktop drag-and-drop

  const handleDragStart = (e: DragEvent, imageId: string) => {
    e.dataTransfer.effectAllowed = "move"

    setDraggingImageId(imageId)
  }

  const handleDragEnd = () => setDraggingImageId(null)

  const handleFrameDragOver = (e: DragEvent, frameId: string) => {
    e.preventDefault()

    e.dataTransfer.dropEffect = draggingArrowId
      ? "copy"
      : "move"

    setOverFrameId(frameId)
  }

  const handleFrameDragLeave = () => setOverFrameId(null)

  const handleFrameDrop = (e: DragEvent, frameId: string) => {
    e.preventDefault()

    setOverFrameId(null)

    if (draggingFrameId) {
      updateSeqFrames(reorderFrames(activeSeq.frames, draggingFrameId, frameId))
      setDraggingFrameId(null)
      return
    }

    if (draggingArrowId) {
      updateSeqFrames(
        activeSeq.frames.map((frame) =>
          frame.id === frameId
            ? {
                ...frame,
                movementIds: frame.movementIds.includes(draggingArrowId)
                  ? frame.movementIds
                  : [...frame.movementIds, draggingArrowId],
              }
            : frame,
        ),
      )
      setDraggingArrowId(null)
      return
    }

    if (!draggingImageId) return

    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, imageId: draggingImageId } : f,
      ),
    )

    setDraggingImageId(null)
  }

  const reorderFrames = (
    frames: StoryFrame[],
    sourceFrameId: string,
    targetFrameId: string,
  ) => {
    if (sourceFrameId === targetFrameId) return frames

    const sourceIndex = frames.findIndex((frame) => frame.id === sourceFrameId)
    const targetIndex = frames.findIndex((frame) => frame.id === targetFrameId)
    if (sourceIndex < 0 || targetIndex < 0) return frames

    const next = [...frames]
    const [moved] = next.splice(sourceIndex, 1)
    next.splice(targetIndex, 0, moved)
    return next
  }

  const handleSceneDragStart = (
    event: DragEvent,
    frameId: string,
  ) => {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData("text/frame-id", frameId)
    setDraggingFrameId(frameId)
  }

  const handleArrowDragStart = (
    event: DragEvent,
    arrowId: string,
  ) => {
    event.dataTransfer.effectAllowed = "copy"
    event.dataTransfer.setData("text/arrow-id", arrowId)
    setDraggingArrowId(arrowId)
  }

  // Tablet/phone tap-to-place fallback (kept alongside real drag, below, for

  // kids who find precise dragging tricky)

  const handleTileTap = (imageId: string) => {
    if (!isCompact) return

    setSelectedImageId((prev) => (prev === imageId ? null : imageId))
  }

  const handleFrameTap = (frameId: string) => {
    if (!isCompact || !selectedImageId) return

    updateSeqFrames(
      activeSeq.frames.map((f) =>
        f.id === frameId ? { ...f, imageId: selectedImageId } : f,
      ),
    )

    setSelectedImageId(null)
  }

  // Custom touch/pointer-based drag-and-drop — works identically for finger or

  // mouse, unlike HTML5 native DnD which touch browsers don't support. Used on

  // tablet and phone where both the library and storyboard are visible at once.

  const hitTestFrame = (x: number, y: number): string | null => {
    for (const fid of Object.keys(frameElRefs.current)) {
      const el = frameElRefs.current[fid]

      if (!el) continue

      const r = el.getBoundingClientRect()

      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return fid
    }

    return null
  }

  const handleTilePointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    img: UploadedImage,
  ) => {
    if (!isCompact) return

    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* not supported, ignore */
    }

    dragStateRef.current = {
      imageId: img.id,

      pointerId: e.pointerId,

      startX: e.clientX,

      startY: e.clientY,

      lastX: e.clientX,

      lastY: e.clientY,

      dragging: false,
    }
  }

  const handleTilePointerMove = (
    e: ReactPointerEvent<HTMLDivElement>,
    img: UploadedImage,
  ) => {
    if (!isCompact) return

    const ds = dragStateRef.current

    if (!ds || ds.imageId !== img.id) return

    ds.lastX = e.clientX

    ds.lastY = e.clientY

    if (!ds.dragging) {
      const dist = Math.hypot(e.clientX - ds.startX, e.clientY - ds.startY)

      if (dist < 10) return // small movement threshold before it counts as a drag, not a tap

      ds.dragging = true

      setDragPreview(img)
    }

    if (ghostRef.current) {
      ghostRef.current.style.left = `${e.clientX}px`

      ghostRef.current.style.top = `${e.clientY}px`
    }

    const hovered = hitTestFrame(e.clientX, e.clientY)

    setOverFrameId((prev) => (prev === hovered ? prev : hovered))
  }

  const handleTilePointerUp = (
    e: ReactPointerEvent<HTMLDivElement>,
    img: UploadedImage,
  ) => {
    if (!isCompact) return

    const ds = dragStateRef.current

    if (ds && ds.dragging) {
      const dropFrameId = hitTestFrame(e.clientX, e.clientY)

      if (dropFrameId) {
        updateSeqFrames(
          activeSeq.frames.map((f) =>
            f.id === dropFrameId ? { ...f, imageId: img.id } : f,
          ),
        )
      }
    }

    dragStateRef.current = null

    setDragPreview(null)

    setOverFrameId(null)
  }

  const handleTilePointerCancel = () => {
    dragStateRef.current = null

    setDragPreview(null)

    setOverFrameId(null)
  }

  const getImage = (id: string | null) =>
    id ? (images.find((i) => i.id === id) ?? null) : null

  const openFrameCropper = (frameId: string) => {
    const frame = activeSeq.frames.find((item) => item.id === frameId)
    const image = getImage(frame?.imageId ?? null)
    if (!frame || !image) return

    openImageCropper(
      image,
      frame.id,
      frame.aspectRatio ?? DEFAULT_SCENE_ASPECT_RATIO,
    )
  }

  // PDF export — combines every sequence into one PDF, one section per sequence

  const exportAllPDF = async () => {
    if (sequences.length === 0) return

    setExportingAll(true)

    const doc = new jsPDF({
      orientation: "landscape",
      unit: "mm",
      format: "a4",
    })

    const pageW = 297

    const pageH = 210

    const margin = 10

    const pdfCols = 3

    const gap = 4

    const cellW = (pageW - margin * 2 - gap * (pdfCols - 1)) / pdfCols

    const imgH = cellW * (9 / 16)

    const captionH = 8

    const voiceH = 5

    const cellH = imgH + captionH + voiceH + 2

    for (let s = 0; s < sequences.length; s++) {
      const seq = sequences[s]

      if (s > 0) doc.addPage() // start every sequence on its own page

      doc.setFontSize(14)

      doc.setTextColor(23, 23, 23)

      doc.text(seq.name, margin, margin + 5)

      const startY = margin + 12

      const rowsPerPage = Math.floor((pageH - startY - margin) / (cellH + gap))

      for (let i = 0; i < seq.frames.length; i++) {
        const frame = seq.frames[i]

        const col = i % pdfCols

        const row = Math.floor(i / pdfCols)

        if (row > 0 && col === 0 && row % rowsPerPage === 0) {
          doc.addPage()
        }

        const x = margin + col * (cellW + gap)

        const y = startY + (row % rowsPerPage) * (cellH + gap)

        doc.setDrawColor(23, 23, 23)

        doc.setLineWidth(0.3)

        doc.rect(x, y, cellW, cellH)

        const img = getImage(frame.imageId)

        let imagePlaced = false

        if (img) {
          const dataUrl = await toDataUrl(img.url)

          if (dataUrl) {
            try {
              doc.addImage(dataUrl, "JPEG", x, y, cellW, imgH)

              imagePlaced = true
            } catch (err) {
              console.warn(
                "Exportación PDF: jsPDF no pudo integrar la imagen",
                img.url,
                err,
              )
            }
          }
        }

        if (!imagePlaced) {
          doc.setFillColor(225, 198, 170)

          doc.rect(x, y, cellW, imgH, "F")

          if (img) {
            // Image existed but failed to embed — flag it instead of leaving it silently blank

            doc.setFontSize(6)

            doc.setTextColor(23, 23, 23)

            doc.text("Imagen no disponible", x + cellW / 2, y + imgH / 2, {
              align: "center",
            })
          }
        }

        doc.setFontSize(6)

        doc.setTextColor(112, 112, 112)

        doc.text(String(i + 1).padStart(2, "0"), x + 1.5, y + 3.5)

        doc.setFontSize(7)

        doc.setTextColor(23, 23, 23)

        const captionY = y + imgH + 4

        doc.text(frame.caption || "", x + 2, captionY, { maxWidth: cellW - 4 })

        if (frame.voiceOverUrl) {
          doc.setFontSize(6)

          doc.setTextColor(74, 74, 74)

          doc.text("Narración grabada", x + 2, captionY + 4)
        }
      }
    }

    doc.save("SB - todas las secuencias.pdf")

    setExportingAll(false)
  }

  // Public web export: store a manifest and audio assets, then link back to

  // this app's responsive public viewer instead of serving HTML from Storage.

  const exportInteractiveHTML = async () => {
    if (sequences.length === 0) return

    setExportingHtml(true)

    try {
      const publicSequences: PublicStoryboardSequence[] = []

      for (const seq of sequences) {
        const frames: PublicStoryboardFrame[] = []

        for (const frame of seq.frames) {
          const img = getImage(frame.imageId)

          let audioUrl: string | null = null

          if (frame.voiceOverUrl) {
            if (frame.voiceOverUrl.startsWith(PUBLIC_AUDIO_URL_PREFIX)) {
              audioUrl = frame.voiceOverUrl
            } else {
              const audioResponse = await fetch(frame.voiceOverUrl)

              if (!audioResponse.ok)
                throw new Error(
                  `Audio upload source failed: ${audioResponse.status}`,
                )

              const audioBlob = await audioResponse.blob()

              const extension = audioBlob.type.includes("mp4") ? "mp4" : "webm"

              const audioPath = `${PUBLIC_STORYBOARD_PREFIX}audio-${crypto.randomUUID()}.${extension}`

              const { error } = await supabase.storage
                .from(BUCKET)
                .upload(audioPath, audioBlob, {
                  contentType: audioBlob.type || "audio/webm",

                  cacheControl: "31536000",

                  upsert: false,
                })

              if (error) throw error

              audioUrl = supabase.storage.from(BUCKET).getPublicUrl(audioPath)
                .data.publicUrl
            }
          }

          frames.push({
            caption: frame.caption || "",
            aspectRatio: frame.aspectRatio ?? DEFAULT_SCENE_ASPECT_RATIO,
            movementIds: frame.movementIds ?? [],
            imageUrl: img?.url ?? null,
            audioUrl,
          })
        }

        publicSequences.push({ name: seq.name, frames })
      }

      const manifestPath =
        editManifestPath ??
        `${PUBLIC_STORYBOARD_PREFIX}storyboard-${Date.now()}-${crypto.randomUUID()}.json`

      const manifest: PublicStoryboardManifest = {
        version: 1,
        sequences: publicSequences,
      }

      await savePublicStoryboard(manifestPath, manifest)

      const publicUrl = `${window.location.origin}${window.location.pathname}?storyboard=${encodeURIComponent(manifestPath)}`

      setInteractiveHtmlUrl(publicUrl)
      setPublishDialogOpen(true)
      setLinkCopied(false)
      setLinkCopyError(null)
    } catch (err) {
      console.error("No se pudo publicar el storyboard interactivo", err)

      window.alert(
        `El storyboard interactivo no se pudo publicar: ${
          err instanceof Error ? err.message : "erreur inconnue"
        }`,
      )
    } finally {
      setExportingHtml(false)
    }
  }

  if (editLoading) {
    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          color: C.inkDim,
          fontFamily: sans,
        }}
      >
        Cargando el storyboard para editar…
      </div>
    )
  }

  if (editLoadError) {
    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          color: C.ink,
          fontFamily: sans,
        }}
      >
        {editLoadError}
      </div>
    )
  }

  const ungrouped = images.filter((i) => !i.folderId)

  const mobileImages =
    mobileFolderId === "all"
      ? images
      : mobileFolderId === "none"
        ? ungrouped
        : images.filter((image) => image.folderId === mobileFolderId)

  // Full-featured tile — used in the tablet/desktop library column. Supports

  // native HTML5 drag (desktop) and custom pointer-based drag (tablet/phone).

  const renderImageTile = (img: UploadedImage) => (
    <div
      key={img.id}
      className={`image-tile${
        selectedImageId === img.id ? " is-selected" : ""
      }`}
      draggable={!isCompact}
      onDragStart={(e) => handleDragStart(e, img.id)}
      onDragEnd={handleDragEnd}
      onClick={() => handleTileTap(img.id)}
      onPointerDown={(e) => handleTilePointerDown(e, img)}
      onPointerMove={(e) => handleTilePointerMove(e, img)}
      onPointerUp={(e) => handleTilePointerUp(e, img)}
      onPointerCancel={handleTilePointerCancel}
      style={{
        position: "relative",

        borderRadius: 8,

        overflow: "visible",

        border: `1.5px solid ${C.border}`,

        aspectRatio: "16/9",

        background: C.surface,

        touchAction: isCompact ? "pan-y" : undefined,
      }}
    >
      <div
        style={{
          width: "100%",
          height: "100%",
          overflow: "hidden",
          borderRadius: 6,
        }}
      >
        <img
          src={img.url}
          alt={img.name}
          loading="lazy"
          decoding="async"
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
            pointerEvents: "none",
          }}
        />
      </div>
      <div
        style={{
          position: "absolute",
          top: 4,
          right: 4,
          display: "flex",
          gap: 3,
        }}
      >
        <div style={{ position: "relative" }}>
          <button
            onClick={(e) => {
              e.stopPropagation()
              setAssigningImageId(assigningImageId === img.id ? null : img.id)
            }}
            style={{
              background: "rgba(23,23,23,0.75)",
              border: "none",
              borderRadius: 5,
              color: "#ffffff",
              width: 20,
              height: 20,
              fontSize: 10,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            title="Mover a una carpeta"
          >
            ⌄
          </button>
          {assigningImageId === img.id && (
            <div
              style={{
                position: "absolute",
                top: 22,
                right: 0,
                background: C.surface,
                border: `1.5px solid ${C.border}`,
                borderRadius: 7,
                zIndex: 100,
                minWidth: 140,
                padding: 4,
                boxShadow: "0 3px 10px rgba(0,0,0,0.18)",
              }}
            >
              {[{ id: null, name: "Sin carpeta" }, ...folders].map((f) => (
                <div
                  key={f.id ?? "none"}
                  onClick={(e) => {
                    e.stopPropagation()
                    moveImageToFolder(img.id, f.id)
                  }}
                  style={{
                    padding: "5px 8px",
                    fontSize: 12,
                    fontWeight: 500,
                    color: img.folderId === f.id ? C.blueDark : C.ink,
                    cursor: "pointer",
                    borderRadius: 5,
                  }}
                >
                  {f.name}
                </div>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label={`Recortar ${img.name}`}
          title="Recortar"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            openImageCropper(img)
          }}
          style={{
            background: "rgba(23,23,23,0.75)",
            border: "none",
            borderRadius: 5,
            color: "#ffffff",
            width: 20,
            height: 20,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 3,
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m15 5 4 4" />
            <path d="m13 7 4 4" />
            <path d="m3 21 3.5-.7L19 7.8a2.1 2.1 0 0 0-3-3L3.7 17.5 3 21Z" />
          </svg>
        </button>
        {modificationsEnabled && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              removeImage(img.id)
            }}
            style={{
              background: "rgba(23,23,23,0.75)",
              border: "none",
              borderRadius: 5,
              color: "#ffffff",
              width: 20,
              height: 20,
              fontSize: 11,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            title="Eliminar"
          >
            ×
          </button>
        )}
      </div>
    </div>
  )

  // Compact tile — used in the phone bottom filmstrip. Simplified (no folder

  // menu) to fit a small horizontal strip.

  const renderFilmstripTile = (img: UploadedImage) => (
    <div
      key={img.id}
      className={
        selectedImageId === img.id ? "image-tile is-selected" : "image-tile"
      }
      onClick={() => handleTileTap(img.id)}
      onPointerDown={(e) => handleTilePointerDown(e, img)}
      onPointerMove={(e) => handleTilePointerMove(e, img)}
      onPointerUp={(e) => handleTilePointerUp(e, img)}
      onPointerCancel={handleTilePointerCancel}
      style={{
        position: "relative",

        flexShrink: 0,

        width: 104,

        height: 78,

        borderRadius: 8,

        overflow: "hidden",

        border: `1.5px solid ${C.border}`,

        background: C.surface,

        touchAction: "pan-x",
      }}
    >
      <img
        src={img.url}
        alt={img.name}
        loading="lazy"
        decoding="async"
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          display: "block",
          pointerEvents: "none",
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 3,
          right: 3,
          display: "flex",
          gap: 2,
        }}
      >
        <button
          type="button"
          aria-label={`Recortar ${img.name}`}
          title="Recortar"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            openImageCropper(img)
          }}
          style={{
            background: "rgba(23,23,23,0.75)",
            border: "none",
            borderRadius: 5,
            color: "#ffffff",
            width: 19,
            height: 19,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 2,
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m15 5 4 4" />
            <path d="m13 7 4 4" />
            <path d="m3 21 3.5-.7L19 7.8a2.1 2.1 0 0 0-3-3L3.7 17.5 3 21Z" />
          </svg>
        </button>
        {modificationsEnabled && (
          <button
            type="button"
            aria-label={`Eliminar ${img.name}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              removeImage(img.id)
            }}
            style={{
              background: "rgba(23,23,23,0.75)",
              border: "none",
              borderRadius: 5,
              color: "#ffffff",
              width: 19,
              height: 19,
              fontSize: 10,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            ×
          </button>
        )}
      </div>
    </div>
  )

  const cropPreviewAspect = getAspectRatioValue(cropAspectRatio)
  const cropAspectFormatLabel =
    SCENE_FORMATS.find((format) => format.aspectRatio === cropAspectRatio)
      ?.label ?? "16:9"
  const cropSourceAspect = cropImageDimensions
    ? cropImageDimensions.width / cropImageDimensions.height
    : cropPreviewAspect
  const cropPreviewImageWidth =
    cropSourceAspect >= cropPreviewAspect
      ? 100 * cropZoom
      : (cropSourceAspect / cropPreviewAspect) * 100 * cropZoom
  const cropPreviewImageHeight =
    cropSourceAspect >= cropPreviewAspect
      ? (cropPreviewAspect / cropSourceAspect) * 100 * cropZoom
      : 100 * cropZoom
  const cropPreviewImageLeft = (100 - cropPreviewImageWidth) / 2
  const cropPreviewImageTop = (100 - cropPreviewImageHeight) / 2
  const cropSelectionLeft = cropSelection.x * 100
  const cropSelectionTop = cropSelection.y * 100
  const cropSelectionWidth = cropSelection.width * 100
  const cropSelectionHeight = cropSelection.height * 100
  const cropHandles: Array<{
    id: CropHandle
    left: string
    top: string
    cursor: string
    label: string
  }> = [
    {
      id: "nw",
      left: "0%",
      top: "0%",
      cursor: "nwse-resize",
      label: "esquina superior izquierda",
    },
    {
      id: "n",
      left: "50%",
      top: "0%",
      cursor: "ns-resize",
      label: "borde superior",
    },
    {
      id: "ne",
      left: "100%",
      top: "0%",
      cursor: "nesw-resize",
      label: "esquina superior derecha",
    },
    {
      id: "e",
      left: "100%",
      top: "50%",
      cursor: "ew-resize",
      label: "borde derecho",
    },
    {
      id: "se",
      left: "100%",
      top: "100%",
      cursor: "nwse-resize",
      label: "esquina inferior derecha",
    },
    {
      id: "s",
      left: "50%",
      top: "100%",
      cursor: "ns-resize",
      label: "borde inferior",
    },
    {
      id: "sw",
      left: "0%",
      top: "100%",
      cursor: "nesw-resize",
      label: "esquina inferior izquierda",
    },
    {
      id: "w",
      left: "0%",
      top: "50%",
      cursor: "ew-resize",
      label: "borde izquierdo",
    },
  ]
  const cropOutputWidth = cropImageDimensions
    ? Math.round(
        (cropSelection.width * cropImageDimensions.width * 100) /
          cropPreviewImageWidth,
      )
    : 0
  const cropOutputHeight = cropImageDimensions
    ? Math.round(
        (cropSelection.height * cropImageDimensions.height * 100) /
          cropPreviewImageHeight,
      )
    : 0

  const libraryContent = (
    <>
      <div
        style={{
          padding: "12px 14px 10px",
          borderBottom: `1px solid ${C.border}`,
          display: "flex",
          alignItems: "center",
          gap: 6,
        }}
      >
        <span
          style={{
            fontSize: 16,
            fontWeight: 600,
            color: C.ink,
            fontFamily: display,
            flex: 1,
          }}
        >
          Biblioteca ({images.length})
        </span>
        <button
          onClick={addFolder}
          style={{
            background: "none",
            border: `1.5px solid ${C.ink}`,
            borderRadius: 7,
            color: C.ink,
            fontSize: 11,
            fontWeight: 600,
            padding: "4px 8px",
            cursor: "pointer",
            fontFamily: sans,
          }}
          title="Nueva carpeta"
        >
          + Carpeta
        </button>
      </div>

      <div style={{ padding: "10px 14px", display: "flex", gap: 6 }}>
        <button
          onClick={() => setImageImportMenuOpen(true)}
          disabled={uploading}
          style={{
            flex: 1,
            padding: "12px 4px",
            background: uploading ? C.sand : "transparent",
            border: `1.5px dashed ${C.gold}`,
            borderRadius: 10,
            color: C.goldDark,
            fontSize: 13,
            fontWeight: 600,
            cursor: uploading ? "default" : "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            fontFamily: sans,
          }}
        >
          {uploading ? "Optimizando…" : "+ Imagen"}
        </button>
      </div>
      {isCompact && (
        <div
          style={{
            margin: "-2px 14px 8px",
            fontSize: 12,
            color: C.inkDim,
            fontFamily: sans,
            fontWeight: 500,
            textAlign: "center",
          }}
        >
          Arrastra una imagen a una escena
        </div>
      )}

      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: "0 14px 16px",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        {images.length === 0 && (
          <div
            style={{
              marginTop: 20,
              textAlign: "center",
              color: C.inkDim,
              fontSize: 13,
              fontWeight: 500,
              lineHeight: 1.6,
              fontFamily: sans,
            }}
          >
            Importa imágenes para
            <br />
            comenzar tu storyboard
          </div>
        )}
        {folders.map((folder) => {
          const folderImages = images.filter((i) => i.folderId === folder.id)

          return (
            <div
              key={folder.id}
              onDragOver={(event) => {
                event.preventDefault()
                event.dataTransfer.dropEffect = "move"
                setOverFolderId(folder.id)
              }}
              onDragLeave={() => setOverFolderId((current) =>
                current === folder.id ? null : current,
              )}
              onDrop={(event) => {
                event.preventDefault()
                setOverFolderId(null)
                if (draggingImageId) moveImageToFolder(draggingImageId, folder.id)
                setDraggingImageId(null)
              }}
              style={{
                borderRadius: 8,
                outline:
                  overFolderId === folder.id
                    ? `2px dashed ${C.blue}`
                    : "none",
                outlineOffset: 2,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 5,
                  padding: "4px 0",
                  cursor: "pointer",
                  borderBottom: `1px solid ${C.border}`,
                  marginBottom: folder.collapsed ? 0 : 6,
                }}
                onClick={() => toggleFolder(folder.id)}
              >
                <span
                  style={{
                    color: C.ink,
                    fontSize: 9,
                    transform: folder.collapsed
                      ? "rotate(-90deg)"
                      : "rotate(0deg)",
                    transition: "transform 0.12s",
                    display: "inline-block",
                  }}
                >
                  ▼
                </span>
                {editingFolderId === folder.id ? (
                  <input
                    ref={folderInputRef}
                    value={editingFolderName}
                    onChange={(e) => setEditingFolderName(e.target.value)}
                    onBlur={commitFolderName}
                    onKeyDown={(e) => e.key === "Enter" && commitFolderName()}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      background: "transparent",
                      border: "none",
                      borderBottom: `1.5px solid ${C.gold}`,
                      color: C.ink,
                      fontSize: 12,
                      outline: "none",
                      flex: 1,
                      fontFamily: sans,
                      fontWeight: 500,
                    }}
                  />
                ) : (
                  <span
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      setEditingFolderId(folder.id)
                      setEditingFolderName(folder.name)
                      setTimeout(() => folderInputRef.current?.select(), 30)
                    }}
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: C.ink,
                      flex: 1,
                      userSelect: "none",
                    }}
                  >
                    {folder.name}
                  </span>
                )}
                <span
                  style={{
                    fontSize: 10,
                    color: C.inkDim,
                    fontFamily: sans,
                    fontWeight: 500,
                  }}
                >
                  {folderImages.length}
                </span>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    setTargetFolderId(folder.id)
                    setTimeout(() => fileInputRef.current?.click(), 0)
                  }}
                  style={{
                    width: 22,
                    height: 22,
                    border: `1px solid ${C.border}`,
                    borderRadius: 5,
                    background: C.surface,
                    color: C.ink,
                    fontSize: 14,
                    lineHeight: 1,
                    cursor: "pointer",
                    display: "grid",
                    placeItems: "center",
                    padding: 0,
                  }}
                  title={`Agregar imagen a ${folder.name}`}
                  aria-label={`Agregar imagen a ${folder.name}`}
                >
                  +
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    removeFolder(folder.id)
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: C.inkDim,
                    fontSize: 12,
                    cursor: "pointer",
                    padding: 0,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              </div>
              {!folder.collapsed && (
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "1fr",
                    gap: 8,
                  }}
                >
                  {folderImages.length === 0 ? (
                    <div
                      style={{
                        fontSize: 11,
                        color: C.inkDim,
                        fontWeight: 500,
                        padding: "4px 0",
                        textAlign: "center",
                      }}
                    >
                      Vacía
                    </div>
                  ) : (
                    folderImages.map(renderImageTile)
                  )}
                </div>
              )}
            </div>
          )
        })}
        {ungrouped.length > 0 && (
          <div
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = "move"
              setOverFolderId("none")
            }}
            onDragLeave={() => setOverFolderId((current) =>
              current === "none" ? null : current,
            )}
            onDrop={(event) => {
              event.preventDefault()
              setOverFolderId(null)
              if (draggingImageId) moveImageToFolder(draggingImageId, null)
              setDraggingImageId(null)
            }}
            style={{
              display: "grid",
              gridTemplateColumns: "1fr",
              gap: 8,
              borderRadius: 8,
              outline:
                overFolderId === "none"
                  ? `2px dashed ${C.blue}`
                  : "none",
              outlineOffset: 2,
            }}
          >
            {folders.length > 0 && (
              <div
                style={{
                  gridRow: 1,
                  gridColumn: "1 / -1",
                  fontSize: 11,
                  fontWeight: 600,
                  color: C.inkDim,
                  fontFamily: sans,
                  padding: "4px 0",
                  borderBottom: `1px solid ${C.border}`,
                  marginBottom: 2,
                }}
              >
                Sin carpeta
              </div>
            )}
            {ungrouped.map(renderImageTile)}
          </div>
        )}
      </div>
    </>
  )

  return (
    <div
      onClick={() => setAssigningImageId(null)}
      style={{
        display: "grid",

        gridTemplateColumns: isPhone
          ? "1fr"
          : isCompact
            ? "200px 1fr"
            : "260px 1fr 220px",

        gridTemplateRows: isPhone
          ? "auto 44px minmax(0, 1fr) auto"
          : isCompact
            ? "auto 44px minmax(0, 1fr)"
            : "56px 44px minmax(0, 1fr)",

        height: "100dvh",

        width: "100vw",

        background: C.bg,

        color: C.ink,

        fontFamily: sans,

        overflow: "hidden",
      }}
    >
      {/* Single shared hidden file input, used by both the sidebar and filmstrip import buttons */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: "none" }}
        onChange={(e) => {
          handleUpload(e.target.files, targetFolderId)
          e.currentTarget.value = ""
        }}
      />

      {/* Top bar */}
      <div
        style={{
          gridColumn: "1 / -1",
          display: "flex",
          alignItems: "center",
          padding: isPhone ? "6px 8px" : isCompact ? "8px 10px" : "0 14px",
          gap: isCompact ? 6 : 10,
          background: C.ink,
          flexWrap: isPhone ? "wrap" as const : "nowrap" as const,
          minWidth: 0,
          overflow: "visible",
          position: "relative",
          zIndex: 300,
        }}
      >
        <button
          onClick={() => {
            setSettingsOpen(true)
            setAdminPasscode("")
            setSettingsUnlocked(false)
            setModificationsError(null)
          }}
          aria-label="Abrir ajustes"
          title="Ajustes"
          style={{
            border: 0,
            padding: 0,
            margin: 0,
            background: "transparent",
            cursor: "pointer",
            display: "flex",
            flexShrink: 0,
            borderRadius: 4,
          }}
        >
          <div
            aria-label="Storyboard"
            style={{
              width: isPhone ? 42 : 48,
              height: isPhone ? 42 : 48,
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
              borderRadius: 8,
              background: "#ffffff",
              color: "#171717",
              fontFamily: sans,
              fontSize: isPhone ? 14 : 16,
              fontWeight: 800,
              letterSpacing: "-0.04em",
            }}
          >
            SB
          </div>
        </button>
        <span
          style={{
            fontSize: isPhone ? 13 : 17,
            fontWeight: 600,
            color: C.bg,
            fontFamily: display,
            display: isPhone && width < 480 ? "none" : "block",
            flex: isPhone ? "0 1 auto" : isCompact ? "1 1 auto" : undefined,
            minWidth: 0,
          }}
        >
          Storyboard
        </span>
        {!isCompact && (
          <span
            style={{
              fontSize: 12,
              color: C.sand,
              fontFamily: sans,
              fontWeight: 500,
            }}
          >
            {activeSeq?.frames.filter((f) => f.imageId).length ?? 0}/
            {activeSeq?.frames.length ?? 0} escenas
          </span>
        )}

        <div style={{ flex: 1, display: isCompact ? "none" : "block" }} />
        <button
          onClick={exportInteractiveHTML}
          disabled={exportingHtml}
          style={{
            background: "transparent",
            border: "1.5px solid #ffffff",
            borderRadius: 9,
            color: C.bg,
            fontSize: isPhone ? 11 : 12,
            fontWeight: 600,
            fontFamily: sans,
            padding: isCompact ? "7px 5px" : "7px 12px",
            minHeight: 44,
            flex: isCompact ? "1 1 30%" : undefined,
            whiteSpace: "nowrap",
            cursor: exportingHtml ? "default" : "pointer",
          }}
        >
          {exportingHtml
            ? "Generando…"
            : editManifestPath
              ? "Actualizar enlace"
              : "Exportar storyboard"}
        </button>
        <button
          onClick={exportAllPDF}
          disabled={exportingAll}
          style={{
            background: "transparent",
            border: "1.5px solid #deded8",
            borderRadius: 9,
            color: C.bg,
            fontSize: isPhone ? 11 : 12,
            fontWeight: 600,
            fontFamily: sans,
            padding: isCompact ? "7px 5px" : "7px 12px",
            minHeight: 44,
            flex: isCompact ? "1 1 30%" : undefined,
            whiteSpace: "nowrap",
            cursor: exportingAll ? "default" : "pointer",
          }}
        >
          {exportingAll
            ? "Generando…"
            : isCompact
              ? "Exportar PDF"
              : "Exportar todo a PDF"}
        </button>
        <div
          ref={addSceneMenuRef}
          style={{
            position: "relative",
            flex: isCompact ? "1 1 30%" : undefined,
          }}
        >
          <button
            type="button"
            aria-expanded={addSceneMenuOpen}
            aria-controls="scene-format-menu"
            onClick={() => setAddSceneMenuOpen((open) => !open)}
            style={{
              width: "100%",
              background: C.ink,
              border: `1px solid ${C.ink}`,
              borderRadius: 9,
              color: "#ffffff",
              fontSize: isPhone ? 11 : 12,
              fontWeight: 700,
              fontFamily: sans,
              padding: isCompact ? "7px 5px" : "7px 14px",
              minHeight: 44,
              cursor: "pointer",
            }}
          >
            + Escena
          </button>
          {addSceneMenuOpen && (
            <div
              id="scene-format-menu"
              aria-label="Elegir el formato de la escena"
              onPointerDown={(event) => event.stopPropagation()}
              style={{
                position: "absolute",
                top: "calc(100% + 6px)",
                right: 0,
                zIndex: 1000,
                width: 210,
                padding: 6,
                border: "1px solid #171717",
                borderRadius: 10,
                background: C.surface,
                boxShadow: "0 10px 28px rgba(0,0,0,0.22)",
              }}
            >
              {SCENE_FORMATS.map((format) => (
                <button
                  key={format.aspectRatio}
                  type="button"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => addFrame(format.aspectRatio)}
                  onMouseEnter={(event) => {
                    event.currentTarget.style.background = "#f0f0ed"
                  }}
                  onMouseLeave={(event) => {
                    event.currentTarget.style.background = "transparent"
                  }}
                  style={{
                    display: "block",
                    width: "100%",
                    minHeight: 40,
                    padding: "8px 10px",
                    border: "none",
                    borderRadius: 6,
                    background: "transparent",
                    color: C.ink,
                    fontFamily: sans,
                    fontSize: 13,
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  {format.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Zellige divider */}
      {/* No reserved decorative strip; the two layout rows below are header and tabs. */}

      {/* Tab bar */}
      <div
        style={{
          gridRow: 2,
          gridColumn: "1 / -1",
          display: "flex",
          alignItems: "stretch",
          borderBottom: `1px solid ${C.border}`,
          overflowX: "auto",
          paddingLeft: isCompact ? 8 : 260,
          background: C.surface,
        }}
      >
        {sequences.map((seq) => {
          const isActive = seq.id === activeSeqId

          return (
            <div
              key={seq.id}
              onClick={() => setActiveSeqId(seq.id)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 6,
                padding: "0 14px",
                cursor: "pointer",
                borderRight: `1px solid ${C.border}`,
                borderBottom: isActive
                  ? `2.5px solid ${C.gold}`
                  : "2.5px solid transparent",
                background: isActive ? C.bg : "transparent",
                flexShrink: 0,
              }}
            >
              {editingTabId === seq.id ? (
                <input
                  ref={tabInputRef}
                  value={editingTabName}
                  onChange={(e) => setEditingTabName(e.target.value)}
                  onBlur={commitTabName}
                  onKeyDown={(e) => e.key === "Enter" && commitTabName()}
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    background: "transparent",
                    border: "none",
                    borderBottom: `1.5px solid ${C.gold}`,
                    color: C.ink,
                    fontSize: 12,
                    outline: "none",
                    width: 90,
                    fontFamily: sans,
                    fontWeight: 500,
                  }}
                />
              ) : (
                <span
                  onDoubleClick={(e) => {
                    e.stopPropagation()
                    setEditingTabId(seq.id)
                    setEditingTabName(seq.name)
                    setTimeout(() => tabInputRef.current?.select(), 30)
                  }}
                  style={{
                    fontSize: 12,
                    fontWeight: isActive ? 700 : 500,
                    color: isActive ? C.ink : C.inkDim,
                    userSelect: "none",
                    maxWidth: 120,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {seq.name}
                </span>
              )}
              {sequences.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    removeSequence(seq.id)
                  }}
                  style={{
                    background: "none",
                    border: "none",
                    color: C.inkDim,
                    fontSize: 12,
                    cursor: "pointer",
                    padding: 0,
                    lineHeight: 1,
                  }}
                >
                  ×
                </button>
              )}
            </div>
          )
        })}
        <button
          onClick={addSequence}
          style={{
            background: "none",
            border: "none",
            borderRight: `1px solid ${C.border}`,
            color: C.goldDark,
            fontSize: 17,
            fontWeight: 600,
            cursor: "pointer",
            padding: "0 14px",
            display: "flex",
            alignItems: "center",
          }}
          title="Nueva secuencia"
        >
          +
        </button>
      </div>

      {/* Library column — tablet & desktop only (side-by-side, always visible alongside the storyboard) */}
      {!isPhone && (
        <div
          style={{
            gridRow: 3,
            borderRight: `1px solid ${C.border}`,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            background: C.surface,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {libraryContent}
        </div>
      )}

      {/* Storyboard — always visible, on every screen size */}
      <div
        style={{
          gridRow: 3,
          overflow: "auto",
          minWidth: 0,
          padding: isCompact ? "12px" : "14px 18px",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
        }}
      >
        {activeSeq && (
          <div
            style={{
              display: "grid",

              gridTemplateColumns: `repeat(${isCompact ? frameCols : 3}, 1fr)`,

              gridTemplateRows: undefined,

              gridAutoRows: "max-content",

              gap: "10px",

              flex: 1,

              height: isCompact ? "auto" : "100%",

              alignContent: "start",
            }}
          >
            {activeSeq.frames.map((frame, idx) => {
              const img = getImage(frame.imageId)
              const aspectRatio =
                frame.aspectRatio ?? DEFAULT_SCENE_ASPECT_RATIO
              const formatLabel =
                SCENE_FORMATS.find(
                  (format) => format.aspectRatio === aspectRatio,
                )?.label ?? "16:9"

              const isOver = overFrameId === frame.id

              const isTapTarget = isCompact && !!selectedImageId

              return (
                <div
                  key={frame.id}
                  ref={(el) => {
                    frameElRefs.current[frame.id] = el
                  }}
                  onClick={() => handleFrameTap(frame.id)}
                  style={{
                    background: C.surface,

                    display: "flex",

                    flexDirection: "column",

                    minHeight: 0,

                    borderRadius: 10,

                    border: `1.5px solid ${
                      isTapTarget || isOver ? C.blue : C.border
                    }`,

                    boxShadow: "0 1px 4px rgba(0,0,0,0.08)",

                    overflow: "hidden",

                    alignSelf: "start",
                  }}
                >
                  {/* Frame strip */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "5px 8px",
                      borderBottom: `1px solid ${C.border}`,
                      flexShrink: 0,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                      <button
                        type="button"
                        draggable={!isCompact}
                        onDragStart={(event) =>
                          handleSceneDragStart(event, frame.id)
                        }
                        onDragEnd={() => setDraggingFrameId(null)}
                        onClick={(event) => event.stopPropagation()}
                        style={{
                          border: "none",
                          background: "transparent",
                          color: C.inkDim,
                          cursor: "grab",
                          fontSize: 14,
                          lineHeight: 1,
                          padding: "2px",
                        }}
                        title="Arrastrar para reorganizar la escena"
                        aria-label="Reorganizar escena"
                      >
                        ⠿
                      </button>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          fontFamily: display,
                          color: "#ffffff",
                          background: C.gold,
                          borderRadius: 5,
                          padding: "1px 7px",
                        }}
                      >
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      {img && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            clearFrame(frame.id)
                          }}
                          style={{
                            background: "none",
                            border: "none",
                            color: C.inkDim,
                            fontSize: 13,
                            cursor: "pointer",
                            padding: 0,
                            lineHeight: 1,
                          }}
                          title="Eliminar la imagen"
                        >
                          ↺
                        </button>
                      )}
                      {img && (
                        <button
                          type="button"
                          aria-label={`Recortar la imagen al formato ${formatLabel}`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation()
                            openFrameCropper(frame.id)
                          }}
                          style={{
                            background: "none",
                            border: "none",
                            color: C.inkDim,
                            fontSize: 12,
                            cursor: "pointer",
                            padding: 0,
                            lineHeight: 1,
                          }}
                          title="Recortar al formato de la escena"
                        >
                          ✎
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          removeFrame(frame.id)
                        }}
                        style={{
                          background: "none",
                          border: "none",
                          color: C.inkDim,
                          fontSize: 13,
                          cursor: "pointer",
                          padding: 0,
                          lineHeight: 1,
                        }}
                        title="Eliminar la escena"
                      >
                        ×
                      </button>
                    </div>
                  </div>

                  {/* Drop zone */}
                  <div
                    onDragOver={(e) => handleFrameDragOver(e, frame.id)}
                    onDragLeave={handleFrameDragLeave}
                    onDrop={(e) => handleFrameDrop(e, frame.id)}
                    style={{
                      aspectRatio,

                      minHeight: 0,

                      position: "relative",

                      background: isOver ? "rgba(23,23,23,0.06)" : C.bg,

                      outline: isOver ? `2px dashed ${C.blue}` : "none",

                      outlineOffset: -2,
                    }}
                  >
                    {frame.movementIds.length > 0 && (
                      <div
                        style={{
                          position: "absolute",
                          left: 8,
                          bottom: 8,
                          zIndex: 3,
                          display: "flex",
                          gap: 4,
                        }}
                        aria-label="Movimientos indicados"
                      >
                        {frame.movementIds.map((movementId) => {
                          const arrow = ARROW_BANK.find(
                            (item) => item.id === movementId,
                          )
                          return arrow ? (
                            <button
                              key={movementId}
                              type="button"
                              onClick={(event) => {
                                event.stopPropagation()
                                updateSeqFrames(
                                  activeSeq.frames.map((item) =>
                                    item.id === frame.id
                                      ? {
                                          ...item,
                                          movementIds: item.movementIds.filter(
                                            (id) => id !== movementId,
                                          ),
                                        }
                                      : item,
                                  ),
                                )
                              }}
                              style={{
                                width: 30,
                                height: 30,
                                padding: 0,
                                borderRadius: 6,
                                background: "rgba(255,255,255,0.92)",
                                border: `1px solid ${C.border}`,
                                color: C.ink,
                                display: "grid",
                                placeItems: "center",
                                boxShadow: "0 1px 4px rgba(0,0,0,0.12)",
                                cursor: "pointer",
                              }}
                              title={arrow.label}
                            >
                              <ArrowGlyph arrow={arrow} size={24} />
                            </button>
                          ) : null
                        })}
                      </div>
                    )}
                    {img ? (
                      <img
                        src={img.url}
                        alt={img.name}
                        loading="lazy"
                        decoding="async"
                        style={{
                          width: "100%",
                          height: "100%",
                          objectFit: "cover",
                          display: "block",
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: "100%",
                          height: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          color: isOver ? C.blue : C.border,
                        }}
                      >
                        <svg
                          width="22"
                          height="22"
                          viewBox="0 0 20 20"
                          fill="none"
                        >
                          <rect
                            x="2"
                            y="4"
                            width="16"
                            height="12"
                            rx="2"
                            stroke="currentColor"
                            strokeWidth="1.3"
                          />
                          <circle cx="7" cy="8" r="1.4" fill="currentColor" />
                          <path
                            d="M2 13l4-3 3 2.5 3-4 6 5"
                            stroke="currentColor"
                            strokeWidth="1.3"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </div>
                    )}
                  </div>

                  {/* Caption */}
                  <input
                    type="text"
                    value={frame.caption}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => updateCaption(frame.id, e.target.value)}
                    placeholder="Descripción…"
                    style={{
                      background: C.surface,
                      border: "none",
                      borderTop: `1px solid ${C.border}`,
                      color: C.ink,
                      fontSize: 12,
                      fontWeight: 400,
                      padding: "7px 8px",
                      fontFamily: sans,
                      outline: "none",
                      width: "100%",
                      flexShrink: 0,
                    }}
                  />

                  {/* Voice over */}
                  <div onClick={(e) => e.stopPropagation()}>
                    <FrameVoiceOver
                      frame={frame}
                      onSave={saveVoiceOver}
                      onDelete={deleteVoiceOver}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Banco de movimientos — tablet/desktop right rail */}
      {!isPhone && !isCompact && (
        <aside
          style={{
            gridColumn: 3,
            gridRow: 3,
            borderLeft: `1px solid ${C.border}`,
            background: C.surface,
            overflowY: "auto",
            padding: "12px 10px",
            minHeight: 0,
          }}
        >
          {(["camera", "frame"] as const).map((category) => (
            <section key={category} style={{ marginBottom: 18 }}>
              <h3
                style={{
                  margin: "0 0 8px",
                  paddingBottom: 6,
                  borderBottom: `1px solid ${C.border}`,
                  color: C.ink,
                  fontFamily: display,
                  fontSize: 12,
                  fontWeight: 700,
                  textTransform: "uppercase",
                  letterSpacing: "0.04em",
                }}
              >
                {category === "camera"
                  ? "Movimientos de cámara"
                  : "Movimiento en cuadro"}
              </h3>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(4, 1fr)",
                  gap: 6,
                }}
              >
                {ARROW_BANK.filter((arrow) => arrow.category === category).map(
                  (arrow) => (
                    <button
                      key={arrow.id}
                      type="button"
                      draggable
                      onDragStart={(event) =>
                        handleArrowDragStart(event, arrow.id)
                      }
                      onDragEnd={() => setDraggingArrowId(null)}
                      title={arrow.label}
                      aria-label={arrow.label}
                      style={{
                        height: 54,
                        border: `1px solid ${C.border}`,
                        borderRadius: 8,
                        background: C.surface,
                        color: C.ink,
                        cursor: "grab",
                        display: "grid",
                        placeItems: "center",
                        padding: 4,
                      }}
                    >
                      <ArrowGlyph arrow={arrow} size={38} />
                    </button>
                  ),
                )}
              </div>
            </section>
          ))}
        </aside>
      )}

      {/* Phone bottom filmstrip — always visible alongside the storyboard grid above */}
      {isPhone && (
        <div
          style={{
            gridRow: 4,
            borderTop: `1px solid ${C.border}`,
            background: C.surface,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "6px 10px 4px",
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                fontFamily: display,
                color: C.ink,
                flex: 1,
              }}
            >
              Biblioteca ({images.length})
            </span>
            <>
              <button
                onClick={() => setImageImportMenuOpen(true)}
                disabled={uploading}
                style={{
                  background: "none",
                  border: `1.5px dashed ${C.gold}`,
                  borderRadius: 7,
                  color: C.goldDark,
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "3px 8px",
                  cursor: uploading ? "default" : "pointer",
                  fontFamily: sans,
                }}
              >
                {uploading ? "Optimizando…" : "+ Imagen"}
              </button>
              <button
                onClick={addFolder}
                style={{
                  background: "none",
                  border: `1.5px solid ${C.ink}`,
                  borderRadius: 7,
                  color: C.ink,
                  fontSize: 11,
                  fontWeight: 600,
                  minHeight: 28,
                  padding: "3px 8px",
                  cursor: "pointer",
                  fontFamily: sans,
                }}
              >
                + Carpeta
              </button>
            </>
          </div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              padding: "0 10px 6px",
              flexWrap: "wrap" as const,
            }}
          >
            <select
              value={mobileFolderId}
              onChange={(e) => setMobileFolderId(e.target.value)}
              aria-label="Mostrar una carpeta"
              style={{
                minHeight: 30,
                flex: 1,
                minWidth: 120,
                border: `1px solid ${C.border}`,
                borderRadius: 6,
                color: C.ink,
                background: C.bg,
                fontSize: 11,
                fontFamily: sans,
                padding: "0 6px",
              }}
            >
              <option value="all">Todas las imágenes</option>
              <option value="none">Sin carpeta</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            {mobileFolderId !== "all" && mobileFolderId !== "none" && (
              <>
                <button
                  onClick={() => {
                    const folder = folders.find(
                      (item) => item.id === mobileFolderId,
                    )
                    if (folder) {
                      setEditingFolderId(folder.id)
                      setEditingFolderName(folder.name)
                      setTimeout(() => folderInputRef.current?.select(), 30)
                    }
                  }}
                  style={{
                    background: "none",
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    color: C.ink,
                    fontSize: 11,
                    minHeight: 30,
                    padding: "3px 7px",
                    cursor: "pointer",
                    fontFamily: sans,
                  }}
                >
                  Cambiar nombre
                </button>
                <button
                  onClick={() => removeFolder(mobileFolderId)}
                  aria-label="Eliminar esta carpeta"
                  style={{
                    background: "none",
                    border: `1px solid ${C.border}`,
                    borderRadius: 6,
                    color: C.blueDark,
                    fontSize: 14,
                    minHeight: 30,
                    width: 30,
                    cursor: "pointer",
                  }}
                >
                  ×
                </button>
              </>
            )}
            {selectedImageId && (
              <select
                value={getImage(selectedImageId)?.folderId ?? "none"}
                onChange={(e) => {
                  moveImageToFolder(
                    selectedImageId,
                    e.target.value === "none" ? null : e.target.value,
                  )
                  setSelectedImageId(null)
                }}
                aria-label="Mover la imagen seleccionada"
                style={{
                  minHeight: 30,
                  flexBasis: "100%",
                  border: `1px solid ${C.gold}`,
                  borderRadius: 6,
                  color: C.ink,
                  background: C.bg,
                  fontSize: 11,
                  fontFamily: sans,
                  padding: "0 6px",
                }}
              >
                <option value="none">
                  Mover la imagen seleccionada: sin carpeta
                </option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    Mover la imagen seleccionada: {folder.name}
                  </option>
                ))}
              </select>
            )}
            {editingFolderId && (
              <input
                ref={folderInputRef}
                value={editingFolderName}
                onChange={(e) => setEditingFolderName(e.target.value)}
                onBlur={commitFolderName}
                onKeyDown={(e) => e.key === "Enter" && commitFolderName()}
                placeholder="Nombre de la carpeta"
                style={{
                  minHeight: 30,
                  flexBasis: "100%",
                  border: `1px solid ${C.gold}`,
                  borderRadius: 6,
                  color: C.ink,
                  background: C.bg,
                  fontSize: 12,
                  fontFamily: sans,
                  padding: "0 7px",
                  outline: "none",
                }}
              />
            )}
          </div>
          <div
            style={{
              flex: 1,
              overflowX: "auto",
              overflowY: "hidden",
              display: "flex",
              gap: 8,
              padding: "0 10px 10px",
              alignItems: "center",
            }}
          >
            {mobileImages.length === 0 && (
              <span
                style={{
                  fontSize: 11,
                  color: C.inkDim,
                  fontWeight: 500,
                  fontFamily: sans,
                  whiteSpace: "nowrap" as const,
                }}
              >
                Importa imágenes para comenzar
              </span>
            )}
            {mobileImages.map(renderFilmstripTile)}
          </div>
        </div>
      )}

      {/* Drag ghost — follows the pointer during a custom touch/mouse drag */}
      {dragPreview && (
        <div
          ref={ghostRef}
          style={{
            position: "fixed",

            left: 0,

            top: 0,

            width: 96,

            height: 64,

            transform: "translate(-48px, -32px)",

            pointerEvents: "none",

            zIndex: 200,

            borderRadius: 8,

            overflow: "hidden",

            border: `2px solid ${C.blue}`,

            boxShadow: "0 4px 14px rgba(0,0,0,0.35)",

            opacity: 0.92,
          }}
        >
          <img
            src={dragPreview.url}
            alt=""
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
              display: "block",
            }}
          />
        </div>
      )}

      {settingsOpen && (
        <div
          onClick={() => {
            setSettingsOpen(false)
            setAdminPasscode("")
            setSettingsUnlocked(false)
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 500,
            display: "grid",
            placeItems: "center",
            padding: 20,
            background: "rgba(25,20,14,0.38)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-title"
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 360px)",
              padding: 22,
              borderRadius: 14,
              border: `1px solid ${C.border}`,
              background: C.surface,
              boxShadow: "0 12px 40px rgba(0,0,0,0.24)",
              color: C.ink,
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                marginBottom: 16,
              }}
            >
              <h2
                id="settings-title"
                style={{ flex: 1, margin: 0, font: `600 20px ${display}` }}
              >
                Ajustes
              </h2>
              <button
                onClick={() => {
                  setSettingsOpen(false)
                  setAdminPasscode("")
                  setSettingsUnlocked(false)
                }}
                aria-label="Cerrar"
                style={{
                  border: 0,
                  background: "transparent",
                  fontSize: 22,
                  color: C.inkDim,
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            </div>
            {settingsUnlocked ? (
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  fontSize: 15,
                  fontWeight: 600,
                }}
              >
                Permitir eliminar imágenes
                <input
                  type="checkbox"
                  checked={modificationsEnabled === true}
                  disabled={settingsBusy || modificationsEnabled === null}
                  onChange={(event) => {
                    void updateModificationsSetting(event.target.checked)
                  }}
                  style={{ width: 22, height: 22, accentColor: C.goldDark }}
                />
              </label>
            ) : (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void unlockSettings()
                }}
              >
                <label
                  htmlFor="settings-passcode"
                  style={{
                    display: "block",
                    marginBottom: 7,
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  Código de acceso
                </label>
                <input
                  id="settings-passcode"
                  type="password"
                  autoComplete="current-password"
                  value={adminPasscode}
                  onChange={(event) => setAdminPasscode(event.target.value)}
                  style={{
                    width: "100%",
                    minHeight: 42,
                    border: `1px solid ${C.border}`,
                    borderRadius: 8,
                    padding: "8px 10px",
                    color: C.ink,
                    background: C.bg,
                  }}
                />
                <button
                  type="submit"
                  disabled={
                    settingsBusy ||
                    !adminPasscode.trim() ||
                    modificationsEnabled === null
                  }
                  style={{
                    width: "100%",
                    minHeight: 42,
                    marginTop: 10,
                    border: 0,
                    borderRadius: 8,
                    background: C.gold,
                    color: "#ffffff",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {settingsBusy ? "Verificando…" : "Desbloquear"}
                </button>
              </form>
            )}
            {modificationsEnabled === null && (
              <button
                onClick={() => {
                  setSettingsBusy(true)

                  requestModificationsSetting()

                    .then(setModificationsEnabled)

                    .catch((error: unknown) => {
                      console.error(
                        "No se pudo recargar el ajuste",
                        error,
                      )

                      setModificationsError("No se pudo cargar el ajuste compartido.")
                    })

                    .finally(() => setSettingsBusy(false))
                }}
                disabled={settingsBusy}
                style={{
                  marginTop: 10,
                  border: 0,
                  padding: 0,
                  background: "transparent",
                  color: C.blueDark,
                  textDecoration: "underline",
                  cursor: "pointer",
                }}
              >
                Reintentar cargar el ajuste
              </button>
            )}
            {modificationsError && (
              <p
                role="alert"
                style={{ margin: "12px 0 0", color: "#a33b2f", fontSize: 12 }}
              >
                {modificationsError}
              </p>
            )}
            {modificationsEnabled !== null && (
              <p
                style={{
                  margin: "14px 0 0",
                  color: C.inkDim,
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                Este ajuste compartido controla únicamente la eliminación de
                imágenes. Agregar imágenes, recortar y gestionar carpetas
                sigue disponible.
              </p>
            )}
          </section>
        </div>
      )}

      {publishDialogOpen && interactiveHtmlUrl && (
        <div
          onClick={() => setPublishDialogOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 520,
            display: "grid",
            placeItems: "center",
            padding: isCompact ? 16 : 24,
            background: "rgba(25,20,14,0.58)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="storyboard-published-title"
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 460px)",
              padding: isCompact ? 22 : 28,
              borderRadius: 16,
              background: C.surface,
              boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
              fontFamily: sans,
              textAlign: "center",
            }}
          >
            <div
              aria-hidden="true"
              style={{
                display: "grid",
                placeItems: "center",
                width: 54,
                height: 54,
                margin: "0 auto 14px",
                borderRadius: "50%",
                background: "#e7f2e9",
                color: "#2f7042",
                fontSize: 28,
                fontWeight: 700,
              }}
            >
              ✓
            </div>
            <h2
              id="storyboard-published-title"
              style={{
                margin: "0 0 8px",
                color: C.ink,
                fontFamily: display,
                fontSize: isCompact ? 21 : 24,
              }}
            >
              {editManifestPath
                ? "¡Storyboard actualizado!"
                : "¡Storyboard publicado!"}
            </h2>
            <p
              style={{
                margin: "0 0 18px",
                color: C.inkDim,
                fontSize: 14,
                lineHeight: 1.5,
              }}
            >
              {editManifestPath
                ? "La versión modificada está disponible en la misma dirección."
                : "Tu storyboard está listo. Aquí tienes el enlace para compartir."}
            </p>
            <input
              aria-label="Enlace público del storyboard"
              readOnly
              value={interactiveHtmlUrl}
              onFocus={(event) => event.currentTarget.select()}
              style={{
                boxSizing: "border-box",
                width: "100%",
                minHeight: 44,
                marginBottom: 10,
                padding: "10px 12px",
                border: `1px solid ${C.border}`,
                borderRadius: 8,
                background: C.bg,
                color: C.ink,
                fontSize: 12,
              }}
            />
            {linkCopyError && (
              <p
                role="alert"
                style={{
                  margin: "0 0 10px",
                  color: "#a33b2f",
                  fontSize: 12,
                  lineHeight: 1.4,
                }}
              >
                {linkCopyError}
              </p>
            )}
            <div style={{ display: "grid", gap: 9 }}>
              <a
                href={interactiveHtmlUrl}
                target="_blank"
                rel="noreferrer"
                style={{
                  display: "grid",
                  placeItems: "center",
                  minHeight: 46,
                  borderRadius: 8,
                  background: C.gold,
                  color: "#ffffff",
                  fontSize: 14,
                  fontWeight: 700,
                  textDecoration: "none",
                }}
              >
                Abrir el enlace
              </a>
              <button
                type="button"
                onClick={async () => {
                  try {
                    if (!navigator.clipboard) {
                      throw new Error(
                        "La copia automática no está disponible en este navegador.",
                      )
                    }
                    await navigator.clipboard.writeText(interactiveHtmlUrl)
                    setLinkCopied(true)
                    setLinkCopyError(null)
                  } catch (error) {
                    setLinkCopied(false)
                    setLinkCopyError(
                      error instanceof Error
                        ? error.message
                        : "No se pudo copiar el enlace.",
                    )
                  }
                }}
                style={{
                  minHeight: 44,
                  border: `1px solid ${C.gold}`,
                  borderRadius: 8,
                  background: "transparent",
                  color: C.ink,
                  fontSize: 13,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {linkCopied ? "¡Enlace copiado!" : "Copiar enlace"}
              </button>
              <button
                type="button"
                onClick={() => setPublishDialogOpen(false)}
                style={{
                  minHeight: 40,
                  border: 0,
                  background: "transparent",
                  color: C.inkDim,
                  fontSize: 13,
                  cursor: "pointer",
                }}
              >
                Cerrar
              </button>
            </div>
          </section>
        </div>
      )}

      {cropImage && (
        <div
          onClick={() => {
            if (!cropSaving) {
              setCropImage(null)
              setCropTargetFrameId(null)
            }
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 530,
            display: "grid",
            placeItems: "center",
            padding: 16,
            background: "rgba(25,20,14,0.58)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="image-crop-title"
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 560px)",
              maxHeight: "90dvh",
              overflowY: "auto",
              padding: isCompact ? 18 : 24,
              borderRadius: 16,
              background: C.surface,
              boxShadow: "0 20px 60px rgba(0,0,0,0.28)",
              color: C.ink,
              fontFamily: sans,
            }}
          >
            <h2
              id="image-crop-title"
              style={{
                margin: "0 0 6px",
                fontFamily: display,
                fontSize: 22,
              }}
            >
              {cropTargetFrameId
                ? `Recortar la imagen — ${cropAspectFormatLabel}`
                : "Recortar la imagen"}
            </h2>
            <p
              style={{
                margin: "0 0 16px",
                color: C.inkDim,
                fontSize: 13,
                lineHeight: 1.5,
              }}
            >
              Utiliza el zoom para ampliar la imagen y desplaza el marco
              para elegir la zona que conservar.
              {cropTargetFrameId
                ? ` El recorte respeta el formato ${cropAspectFormatLabel}.`
                : " Cambia libremente el tamaño de los bordes o las esquinas."}
            </p>
            <div
              ref={cropPreviewRef}
              onPointerMove={moveCropGesture}
              onPointerUp={endCropGesture}
              onPointerCancel={endCropGesture}
              style={{
                position: "relative",
                width: `min(100%, calc(45dvh * ${cropPreviewAspect}))`,
                aspectRatio: cropAspectRatio,
                maxHeight: "45dvh",
                margin: "0 auto",
                overflow: "hidden",
                borderRadius: 8,
                background: C.bg,
                border: `1px solid ${C.border}`,
                touchAction: "none",
              }}
            >
              <img
                src={cropImage.url}
                alt={`Imagen para recortar: ${cropImage.name}`}
                onLoad={(event) => {
                  const dimensions = {
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  }
                  setCropImageDimensions(dimensions)
                  setCropSelection(
                    getInitialCropSelection(
                      dimensions.width,
                      dimensions.height,
                      cropPreviewAspect,
                      cropTargetFrameId !== null,
                    ),
                  )
                  setCropError(null)
                }}
                onError={() =>
                  setCropError("No se pudo cargar la imagen para recortar.")
                }
                style={{
                  position: "absolute",
                  width: `${cropPreviewImageWidth}%`,
                  height: `${cropPreviewImageHeight}%`,
                  maxWidth: "none",
                  maxHeight: "none",
                  left: `${cropPreviewImageLeft}%`,
                  top: `${cropPreviewImageTop}%`,
                  userSelect: "none",
                  pointerEvents: "none",
                }}
              />
              {cropImageDimensions && (
                <>
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: "0 0 auto",
                      height: `${cropSelectionTop}%`,
                      background: "rgba(25,20,14,0.58)",
                      pointerEvents: "none",
                    }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 0,
                      top: `${cropSelectionTop + cropSelectionHeight}%`,
                      right: 0,
                      bottom: 0,
                      background: "rgba(25,20,14,0.58)",
                      pointerEvents: "none",
                    }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: 0,
                      top: `${cropSelectionTop}%`,
                      width: `${cropSelectionLeft}%`,
                      height: `${cropSelectionHeight}%`,
                      background: "rgba(25,20,14,0.58)",
                      pointerEvents: "none",
                    }}
                  />
                  <div
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      left: `${cropSelectionLeft + cropSelectionWidth}%`,
                      top: `${cropSelectionTop}%`,
                      right: 0,
                      height: `${cropSelectionHeight}%`,
                      background: "rgba(25,20,14,0.58)",
                      pointerEvents: "none",
                    }}
                  />
                  <div
                    role="group"
                    aria-label="Marco de recorte"
                    onPointerDown={(event) => beginCropGesture(event, "move")}
                    style={{
                      position: "absolute",
                      zIndex: 2,
                      left: `${cropSelectionLeft}%`,
                      top: `${cropSelectionTop}%`,
                      width: `${cropSelectionWidth}%`,
                      height: `${cropSelectionHeight}%`,
                      minWidth: 12,
                      minHeight: 12,
                      border: `2px solid ${C.blue}`,
                      boxSizing: "border-box",
                      cursor: "move",
                      touchAction: "none",
                    }}
                  >
                    {cropHandles
                      .filter(
                        (handle) =>
                          !cropTargetFrameId ||
                          handle.id === "nw" ||
                          handle.id === "ne" ||
                          handle.id === "se" ||
                          handle.id === "sw",
                      )
                      .map((handle) => (
                      <button
                        key={handle.id}
                        type="button"
                        aria-label={`Cambiar tamaño desde ${handle.label}`}
                        onPointerDown={(event) =>
                          beginCropGesture(event, handle.id)
                        }
                        style={{
                          position: "absolute",
                          left: handle.left,
                          top: handle.top,
                          width: 14,
                          height: 14,
                          padding: 0,
                          transform: "translate(-50%, -50%)",
                          border: `2px solid ${C.blueDark}`,
                          borderRadius: 3,
                          background: "#ffffff",
                          boxShadow: "0 1px 5px rgba(0,0,0,0.35)",
                          cursor: handle.cursor,
                          touchAction: "none",
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
              {!cropImageDimensions && !cropError && (
                <span
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "grid",
                    placeItems: "center",
                    color: C.inkDim,
                    fontSize: 13,
                  }}
                >
                  Cargando la imagen…
                </span>
              )}
            </div>
            <label
              style={{
                display: "grid",
                gridTemplateColumns: "42px 1fr 42px",
                alignItems: "center",
                gap: 10,
                marginTop: 14,
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Zoom
              <input
                aria-label="Zoom de recorte"
                type="range"
                min="1"
                max="3"
                step="0.01"
                value={cropZoom}
                disabled={!cropImageDimensions || cropSaving}
                onChange={(event) => setCropZoom(Number(event.target.value))}
              />
              <span style={{ color: C.inkDim, textAlign: "right" }}>
                {cropZoom.toFixed(1)}×
              </span>
            </label>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
                marginTop: 8,
              }}
            >
              <span
                aria-live="polite"
                style={{ color: C.inkDim, fontSize: 12 }}
              >
                Selección: {cropOutputWidth} × {cropOutputHeight} px
              </span>
              <button
                type="button"
                disabled={!cropImageDimensions || cropSaving}
                onClick={() => {
                  setCropZoom(1)
                  if (cropImageDimensions) {
                    setCropSelection(
                      getInitialCropSelection(
                        cropImageDimensions.width,
                        cropImageDimensions.height,
                        cropPreviewAspect,
                        cropTargetFrameId !== null,
                      ),
                    )
                  }
                }}
                style={{
                  minHeight: 36,
                  padding: "6px 10px",
                  border: `1px solid ${C.border}`,
                  borderRadius: 7,
                  background: "transparent",
                  color: C.inkDim,
                  cursor:
                    !cropImageDimensions || cropSaving ? "default" : "pointer",
                }}
              >
                Restablecer el marco
              </button>
            </div>
            {cropError && (
              <p
                role="alert"
                style={{
                  margin: "12px 0 0",
                  color: "#a33b2f",
                  fontSize: 12,
                  lineHeight: 1.5,
                }}
              >
                {cropError}
              </p>
            )}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                flexWrap: "wrap",
                gap: 8,
                marginTop: 18,
              }}
            >
              <button
                type="button"
                disabled={cropSaving}
                onClick={() => {
                  setCropImage(null)
                  setCropTargetFrameId(null)
                }}
                style={{
                  minHeight: 42,
                  padding: "8px 14px",
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  background: "transparent",
                  color: C.inkDim,
                  cursor: cropSaving ? "default" : "pointer",
                }}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!cropImageDimensions || cropSaving}
                onClick={saveImageCrop}
                style={{
                  minHeight: 42,
                  padding: "8px 16px",
                  border: 0,
                  borderRadius: 8,
                  background: C.gold,
                  color: "#ffffff",
                  fontWeight: 700,
                  cursor:
                    !cropImageDimensions || cropSaving ? "default" : "pointer",
                }}
              >
                {cropSaving
                  ? "Guardando…"
                  : cropTargetFrameId
                    ? "Aplicar al formato de la escena"
                    : "Aplicar recorte"}
              </button>
            </div>
          </section>
        </div>
      )}

      {imageImportMenuOpen && (
        <div
          onClick={() => setImageImportMenuOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 510,
            display: "grid",
            placeItems: "center",
            padding: 20,
            background: "rgba(25,20,14,0.38)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="image-import-title"
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 360px)",
              padding: 22,
              borderRadius: 14,
              background: C.surface,
              boxShadow: "0 16px 48px rgba(0,0,0,0.22)",
              fontFamily: sans,
            }}
          >
            <h2
              id="image-import-title"
              style={{
                margin: "0 0 16px",
                color: C.ink,
                fontFamily: display,
                fontSize: 20,
              }}
            >
              Agregar una imagen
            </h2>
            <div style={{ display: "grid", gap: 10 }}>
              <button
                type="button"
                onClick={() => {
                  setImageImportMenuOpen(false)
                  fileInputRef.current?.click()
                }}
                style={{
                  minHeight: 44,
                  padding: "9px 12px",
                  border: `1px solid ${C.gold}`,
                  borderRadius: 8,
                  background: "transparent",
                  color: C.ink,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Desde el dispositivo
              </button>
              <button
                type="button"
                onClick={() => {
                  setImageImportMenuOpen(false)
                  setImageUrlError(null)
                  setImageUrlDialogOpen(true)
                }}
                style={{
                  minHeight: 44,
                  padding: "9px 12px",
                  border: `1px solid ${C.gold}`,
                  borderRadius: 8,
                  background: "transparent",
                  color: C.ink,
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                Desde una URL
              </button>
              <button
                type="button"
                onClick={() => setImageImportMenuOpen(false)}
                style={{
                  minHeight: 40,
                  padding: "7px 12px",
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  background: "transparent",
                  color: C.inkDim,
                  cursor: "pointer",
                }}
              >
                Cancelar
              </button>
            </div>
          </section>
        </div>
      )}

      {imageUrlDialogOpen && (
        <div
          onClick={() => {
            setImageUrlDialogOpen(false)
            setImageUrlError(null)
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 510,
            display: "grid",
            placeItems: "center",
            padding: 20,
            background: "rgba(25,20,14,0.38)",
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="image-url-title"
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(100%, 420px)",
              padding: 22,
              borderRadius: 14,
              border: `1px solid ${C.border}`,
              background: C.surface,
              boxShadow: "0 12px 40px rgba(0,0,0,0.24)",
              color: C.ink,
            }}
          >
            <h2
              id="image-url-title"
              style={{ margin: "0 0 8px", font: `600 20px ${display}` }}
            >
              Agregar una imagen mediante URL
            </h2>
            <p
              style={{
                margin: "0 0 14px",
                color: C.inkDim,
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              Usa el enlace directo a una imagen pública (JPG, PNG, WebP, etc.).
              Si el sitio bloquea la importación, permanecerá vinculada a la URL
              original y no se optimizará.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                addImageFromUrl()
              }}
            >
              <input
                type="url"
                inputMode="url"
                autoFocus
                disabled={uploading}
                value={imageUrlInput}
                onChange={(event) => {
                  setImageUrlInput(event.target.value)
                  setImageUrlError(null)
                }}
                placeholder="https://exemple.com/image.jpg"
                style={{
                  width: "100%",
                  minHeight: 44,
                  border: `1px solid ${C.border}`,
                  borderRadius: 8,
                  padding: "8px 10px",
                  color: C.ink,
                  background: C.bg,
                }}
              />
              {imageUrlError && (
                <p
                  role="alert"
                  style={{ margin: "8px 0 0", color: "#a33b2f", fontSize: 12 }}
                >
                  {imageUrlError}
                </p>
              )}
              <div
                style={{
                  display: "flex",
                  justifyContent: "flex-end",
                  gap: 8,
                  marginTop: 14,
                }}
              >
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => {
                    setImageUrlDialogOpen(false)
                    setImageUrlError(null)
                  }}
                  style={{
                    minHeight: 40,
                    padding: "7px 12px",
                    border: `1px solid ${C.border}`,
                    borderRadius: 8,
                    background: "transparent",
                    color: C.ink,
                    cursor: "pointer",
                  }}
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={uploading || !imageUrlInput.trim()}
                  style={{
                    minHeight: 40,
                    padding: "7px 14px",
                    border: 0,
                    borderRadius: 8,
                    background: C.gold,
                    color: "#ffffff",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  {uploading ? "Verificando y optimizando…" : "Agregar"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}

export default function AppRouter() {
  if (!isSupabaseConfigured) {
    return (
      <main
        style={{
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: 24,
          background: "#f7f7f5",
          color: "#171717",
          fontFamily: "'Inter','Segoe UI',sans-serif",
        }}
      >
        <section
          style={{
            width: "min(100%, 520px)",
            border: "1px solid #deded8",
            borderRadius: 12,
            background: "#ffffff",
            padding: 24,
          }}
        >
          <div
            style={{
              width: 48,
              height: 48,
              marginBottom: 16,
              borderRadius: 8,
              background: "#171717",
              color: "#ffffff",
              display: "grid",
              placeItems: "center",
              fontWeight: 800,
            }}
          >
            SB
          </div>
          <h1 style={{ margin: "0 0 10px", fontSize: 22 }}>
            Configura el proyecto de Supabase
          </h1>
          <p style={{ margin: 0, color: "#707070", lineHeight: 1.6 }}>
            Crea el proyecto nuevo y añade las variables
            <strong> VITE_SUPABASE_PROJECT_ID </strong> y
            <strong> VITE_SUPABASE_ANON_KEY </strong> en el archivo
            <code> .env.local</code>.
          </p>
        </section>
      </main>
    )
  }

  const manifestPath = new URLSearchParams(window.location.search).get(
    "storyboard",
  )

  const editManifestPath = new URLSearchParams(window.location.search).get(
    "editStoryboard",
  )

  return manifestPath ? (
    <PublicStoryboard manifestPath={manifestPath} />
  ) : (
    <App editManifestPath={editManifestPath} />
  )
}
