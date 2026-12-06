import {
  Component,
  createEffect,
  onCleanup,
  onMount,
} from "solid-js"
import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  Color,
  FogExp2,
  AmbientLight,
  DirectionalLight,
  PointLight,
  SphereGeometry,
  TorusGeometry,
  MeshStandardMaterial,
  MeshBasicMaterial,
  Mesh,
  Vector3,
  Plane,
  Raycaster,
  Vector2,
  LineBasicMaterial,
  BufferGeometry,
  LineSegments,
  SpriteMaterial,
  Sprite,
  CanvasTexture,
  Points,
  PointsMaterial,
  Float32BufferAttribute,
  SRGBColorSpace,
  AdditiveBlending,
} from "three"
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js"
import type { GraphData, GraphNode } from "./scanner"

const CLUSTER_COLORS = [
  0x34d399, // Emerald mint
  0xfbbf24, // Amber gold
  0x38bdf8, // Sky cyan
  0xa78bfa, // Soft violet
  0xfb7185, // Rose coral
  0xf97316, // Warm orange
  0x2dd4bf, // Teal
  0xc084fc, // Lavender
  0x60a5fa, // Cobalt blue
  0xe5a93c, // Whis gold
]

const KIND_COLORS: Record<string, number> = {
  component: 0x38bdf8, // UI: Sky cyan
  module: 0xfbbf24,    // Logic: Amber gold
  server: 0xfb7185,    // Server: Rose coral
  config: 0x34d399,    // Config: Emerald mint
  type: 0xa78bfa,      // Type: Violet
}

function getClusterColor(clusterKey: string, kind?: string): number {
  if (kind && KIND_COLORS[kind]) {
    return KIND_COLORS[kind]
  }
  let hash = 0
  for (let i = 0; i < clusterKey.length; i++) {
    hash = (hash << 5) - hash + clusterKey.charCodeAt(i)
    hash |= 0
  }
  return CLUSTER_COLORS[Math.abs(hash) % CLUSTER_COLORS.length]
}

// Soft radial aura texture for luminous node cores
function createGlowTexture(hexColor: number): CanvasTexture {
  const canvas = document.createElement("canvas")
  canvas.width = 128
  canvas.height = 128
  const ctx = canvas.getContext("2d")
  if (ctx) {
    const c = new Color(hexColor)
    const r = Math.round(c.r * 255)
    const g = Math.round(c.g * 255)
    const b = Math.round(c.b * 255)

    const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.75)`)
    grad.addColorStop(0.28, `rgba(${r}, ${g}, ${b}, 0.28)`)
    grad.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, 0.06)`)
    grad.addColorStop(1, "rgba(0, 0, 0, 0)")

    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 128, 128)
  }
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return texture
}

// Sleek modern glassmorphic label sprite with accent dot
function createTextSprite(text: string, accentHex: number, isDark: boolean): Sprite {
  const canvas = document.createElement("canvas")
  canvas.width = 512
  canvas.height = 96
  const ctx = canvas.getContext("2d")
  if (ctx) {
    ctx.clearRect(0, 0, 512, 96)
    const labelText = text.length > 24 ? `${text.slice(0, 22)}…` : text

    ctx.font = "600 26px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
    const metrics = ctx.measureText(labelText)
    const dotSpace = 24
    const badgeW = Math.min(484, Math.max(130, metrics.width + 44 + dotSpace))
    const badgeH = 54
    const badgeX = (512 - badgeW) / 2
    const badgeY = (96 - badgeH) / 2
    const r = 14

    ctx.beginPath()
    if (typeof (ctx as any).roundRect === "function") {
      ;(ctx as any).roundRect(badgeX, badgeY, badgeW, badgeH, r)
    } else {
      ctx.rect(badgeX, badgeY, badgeW, badgeH)
    }
    ctx.fillStyle = isDark ? "rgba(12, 10, 8, 0.84)" : "rgba(255, 255, 255, 0.92)"
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = isDark ? "rgba(255, 255, 255, 0.14)" : "rgba(20, 14, 6, 0.14)"
    ctx.stroke()

    // Accent dot on left side of badge
    const c = new Color(accentHex)
    ctx.beginPath()
    ctx.arc(badgeX + 20, 48, 6, 0, Math.PI * 2)
    ctx.fillStyle = `rgb(${Math.round(c.r * 255)}, ${Math.round(c.g * 255)}, ${Math.round(c.b * 255)})`
    ctx.fill()

    ctx.textAlign = "left"
    ctx.textBaseline = "middle"
    ctx.fillStyle = isDark ? "#f5f0e8" : "#18120c"
    ctx.fillText(labelText, badgeX + 36, 49)
  }

  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  const spriteMat = new SpriteMaterial({
    map: texture,
    transparent: true,
    opacity: 0.94,
    depthWrite: false,
    depthTest: false,
  })
  const sprite = new Sprite(spriteMat)
  sprite.scale.set(18, 3.4, 1)
  return sprite
}

interface SimNode {
  id: string
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  degree: number
  cluster: string
  data: GraphNode["data"]
}

// Balanced 3D Clustered Force Layout with anti-overlap spacing and exact centering
function simulate3DForceLayout(
  nodes: GraphNode[],
  edges: { data: { source: string; target: string } }[],
  iterations = 140,
): Map<string, Vector3> {
  const simNodes: SimNode[] = []
  const nodeMap = new Map<string, SimNode>()

  const clusterCounts = new Map<string, number>()
  for (const n of nodes) {
    const dir = n.data.package || n.data.kind || "root"
    clusterCounts.set(dir, (clusterCounts.get(dir) || 0) + 1)
  }

  // Distribute cluster anchors on a balanced Fibonacci sphere
  const clusterNames = Array.from(clusterCounts.keys())
  const clusterAnchors = new Map<string, Vector3>()
  const clusterRadius = Math.max(70, Math.min(185, Math.sqrt(nodes.length) * 13))
  const phi = Math.PI * (3 - Math.sqrt(5))

  clusterNames.forEach((cluster, idx) => {
    const y = 1 - (idx / Math.max(1, clusterNames.length - 1)) * 2
    const rAtY = Math.sqrt(Math.max(0, 1 - y * y))
    const theta = phi * idx
    clusterAnchors.set(
      cluster,
      new Vector3(
        Math.cos(theta) * rAtY * clusterRadius,
        y * clusterRadius * 0.85,
        Math.sin(theta) * rAtY * clusterRadius,
      ),
    )
  })

  for (const n of nodes) {
    const cluster = n.data.package || n.data.kind || "root"
    const anchor = clusterAnchors.get(cluster) || new Vector3()
    const jitter = 28

    const simNode: SimNode = {
      id: n.data.id,
      x: anchor.x + (Math.random() - 0.5) * jitter,
      y: anchor.y + (Math.random() - 0.5) * jitter,
      z: anchor.z + (Math.random() - 0.5) * jitter,
      vx: 0,
      vy: 0,
      vz: 0,
      degree: n.data.degree ?? 0,
      cluster,
      data: n.data,
    }
    simNodes.push(simNode)
    nodeMap.set(simNode.id, simNode)
  }

  const validEdges: [SimNode, SimNode][] = []
  for (const e of edges) {
    const s = nodeMap.get(e.data.source)
    const t = nodeMap.get(e.data.target)
    if (s && t && s !== t) {
      validEdges.push([s, t])
    }
  }

  const kRepulsion = 2400
  const kSpring = 0.032
  const baseRestLength = 46
  let temp = 1.0

  for (let step = 0; step < iterations; step++) {
    // 1. Repulsion between nodes with minimum separation floor
    for (let i = 0; i < simNodes.length; i++) {
      const a = simNodes[i]
      for (let j = i + 1; j < simNodes.length; j++) {
        const b = simNodes[j]
        const dx = a.x - b.x
        const dy = a.y - b.y
        const dz = a.z - b.z
        const distSq = dx * dx + dy * dy + dz * dz + 16.0
        const dist = Math.sqrt(distSq)
        if (dist > 340) continue

        const force = (kRepulsion / distSq) * temp
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        const fz = (dz / dist) * force

        a.vx += fx
        a.vy += fy
        a.vz += fz
        b.vx -= fx
        b.vy -= fy
        b.vz -= fz
      }
    }

    // 2. Degree-aware spring attraction so hubs have breathing room
    for (const [s, t] of validEdges) {
      const dx = t.x - s.x
      const dy = t.y - s.y
      const dz = t.z - s.z
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz) + 0.01
      const targetLen = baseRestLength + Math.min(40, (s.degree + t.degree) * 1.1)
      const displacement = dist - targetLen
      const force = displacement * kSpring * temp

      const fx = (dx / dist) * force
      const fy = (dy / dist) * force
      const fz = (dz / dist) * force

      s.vx += fx
      s.vy += fy
      s.vz += fz
      t.vx -= fx
      t.vy -= fy
      t.vz -= fz
    }

    // 3. Gentle cluster anchor pull + origin centering + damping
    for (const n of simNodes) {
      const anchor = clusterAnchors.get(n.cluster)
      if (anchor) {
        n.vx += (anchor.x - n.x) * 0.012 * temp
        n.vy += (anchor.y - n.y) * 0.012 * temp
        n.vz += (anchor.z - n.z) * 0.012 * temp
      }

      n.vx -= n.x * 0.008
      n.vy -= n.y * 0.008
      n.vz -= n.z * 0.008

      n.x += n.vx * 0.48
      n.y += n.vy * 0.48
      n.z += n.vz * 0.48

      n.vx *= 0.56
      n.vy *= 0.56
      n.vz *= 0.56
    }

    temp *= 0.975
  }

  // Center at exact bounding-box midpoint so framing is symmetric
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity
  for (const n of simNodes) {
    if (n.x < minX) minX = n.x
    if (n.x > maxX) maxX = n.x
    if (n.y < minY) minY = n.y
    if (n.y > maxY) maxY = n.y
    if (n.z < minZ) minZ = n.z
    if (n.z > maxZ) maxZ = n.z
  }
  const cx = simNodes.length ? (minX + maxX) / 2 : 0
  const cy = simNodes.length ? (minY + maxY) / 2 : 0
  const cz = simNodes.length ? (minZ + maxZ) / 2 : 0

  const result = new Map<string, Vector3>()
  for (const n of simNodes) {
    result.set(n.id, new Vector3(n.x - cx, n.y - cy, n.z - cz))
  }
  return result
}

export interface KnowledgeGraph3DApi {
  zoomIn: () => void
  zoomOut: () => void
  resetView: () => void
}

export const KnowledgeGraph3D: Component<{
  data: GraphData
  isDark: () => boolean
  selectedNodeId?: string | null
  searchQuery?: string
  activeFilter?: string
  isAutoRotating?: boolean
  ref?: (api: KnowledgeGraph3DApi) => void
  onSelectNode?: (nodeData: GraphNode["data"] | null) => void
}> = (props) => {
  let containerRef: HTMLDivElement | undefined
  let renderer: WebGLRenderer | null = null
  let scene: Scene | null = null
  let camera: PerspectiveCamera | null = null
  let controls: OrbitControls | null = null
  let animationFrameId: number | null = null
  let resizeObserver: ResizeObserver | null = null

  const nodeMeshes = new Map<string, Mesh>()
  const hubRings = new Map<string, Mesh>()
  const nodeSprites = new Map<string, Sprite>()
  const haloSprites = new Map<string, Sprite>()
  const nodeDataMap = new Map<string, GraphNode["data"]>()
  const nodePositions = new Map<string, Vector3>()
  const defaultVisibleLabelIds = new Set<string>()

  const adjacency = new Map<string, Set<string>>()

  let edgeLinesMesh: LineSegments | null = null
  let edgeColorsAttribute: Float32BufferAttribute | null = null
  let originalEdgeColors: Float32Array | null = null
  let edgeIndexMap: { src: string; tgt: string; startIndex: number }[] = []

  let hoverNodeId: string | null = null
  let fitCamPos = new Vector3(0, 20, 380)
  let fitTarget = new Vector3(0, 14, 0)

  let cameraAnimation: {
    startCamPos: Vector3
    targetCamPos: Vector3
    startControlsTarget: Vector3
    targetControlsTarget: Vector3
    startTime: number
    duration: number
  } | null = null

  function computeFitCamera(positions: Map<string, Vector3>) {
    if (!camera || !positions.size) {
      fitCamPos.set(0, 20, 380)
      fitTarget.set(0, 14, 0)
      return
    }

    let minX = Infinity, maxX = -Infinity
    let minY = Infinity, maxY = -Infinity
    let minZ = Infinity, maxZ = -Infinity

    for (const pos of positions.values()) {
      if (pos.x < minX) minX = pos.x
      if (pos.x > maxX) maxX = pos.x
      if (pos.y < minY) minY = pos.y
      if (pos.y > maxY) maxY = pos.y
      if (pos.z < minZ) minZ = pos.z
      if (pos.z > maxZ) maxZ = pos.z
    }

    const spanX = Math.max(80, maxX - minX + 36)
    const spanY = Math.max(80, maxY - minY + 36)
    const spanZ = Math.max(80, maxZ - minZ + 36)

    const vFov = (camera.fov * Math.PI) / 180
    const aspect = Math.max(0.6, camera.aspect || 1.6)
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect)

    const distForY = (spanY / 2) / Math.tan(vFov / 2)
    const distForX = (spanX / 2) / Math.tan(hFov / 2)
    // Add generous padding so top/bottom/sides never clip behind toolbar or hint bar
    const distance = Math.max(distForY, distForX) * 1.32 + spanZ * 0.38

    // Shift camera target slightly up so the whole cluster sits comfortably below the top toolbar
    const topToolbarOffset = spanY * 0.065
    fitTarget.set(0, topToolbarOffset, 0)
    fitCamPos.set(0, topToolbarOffset + distance * 0.08, distance)
  }

  function applyFitImmediate() {
    if (!camera || !controls) return
    camera.position.copy(fitCamPos)
    controls.target.copy(fitTarget)
    controls.update()
  }

  function flyToNode(nodeId: string, duration = 850) {
    const pos = nodePositions.get(nodeId)
    if (!pos || !camera || !controls) return

    const currentDir = new Vector3().subVectors(camera.position, controls.target).normalize()
    if (currentDir.lengthSq() < 0.001) currentDir.set(0, 0.2, 1).normalize()

    const desiredDistance = 85
    const targetCamPos = new Vector3().copy(pos).addScaledVector(currentDir, desiredDistance)

    cameraAnimation = {
      startCamPos: camera.position.clone(),
      targetCamPos,
      startControlsTarget: controls.target.clone(),
      targetControlsTarget: pos.clone(),
      startTime: performance.now(),
      duration,
    }
  }

  function zoomIn() {
    if (!camera || !controls) return
    const dir = new Vector3().subVectors(camera.position, controls.target)
    dir.multiplyScalar(0.75)
    if (dir.length() > controls.minDistance) {
      camera.position.copy(controls.target).add(dir)
      controls.update()
    }
  }

  function zoomOut() {
    if (!camera || !controls) return
    const dir = new Vector3().subVectors(camera.position, controls.target)
    dir.multiplyScalar(1.3)
    if (dir.length() < controls.maxDistance) {
      camera.position.copy(controls.target).add(dir)
      controls.update()
    }
  }

  function resetView() {
    if (!camera || !controls) return
    cameraAnimation = {
      startCamPos: camera.position.clone(),
      targetCamPos: fitCamPos.clone(),
      startControlsTarget: controls.target.clone(),
      targetControlsTarget: fitTarget.clone(),
      startTime: performance.now(),
      duration: 700,
    }
    props.onSelectNode?.(null)
  }

  onMount(() => {
    props.ref?.({
      zoomIn,
      zoomOut,
      resetView,
    })

    if (!containerRef) return

    const width = containerRef.clientWidth || 800
    const height = containerRef.clientHeight || 600

    scene = new Scene()
    camera = new PerspectiveCamera(48, width / height, 0.5, 4000)
    camera.position.copy(fitCamPos)

    renderer = new WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.setSize(width, height)
    renderer.outputColorSpace = SRGBColorSpace
    containerRef.appendChild(renderer.domElement)

    controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.06
    controls.rotateSpeed = 0.85
    controls.zoomSpeed = 1.25
    controls.panSpeed = 0.8
    controls.minDistance = 18
    controls.maxDistance = 1800
    controls.target.copy(fitTarget)

    // Refined studio + cyber-neural rim lighting
    const ambientLight = new AmbientLight(0xffffff, 0.75)
    scene.add(ambientLight)

    const keyLight = new DirectionalLight(0xfff7ed, 1.1)
    keyLight.position.set(180, 240, 200)
    scene.add(keyLight)

    const rimLight = new DirectionalLight(0x38bdf8, 0.85)
    rimLight.position.set(-200, -140, -180)
    scene.add(rimLight)

    const coreGlowLight = new PointLight(0xe5a93c, 0.6, 600)
    coreGlowLight.position.set(0, 0, 0)
    scene.add(coreGlowLight)

    // Subtle ambient starfield
    const dustCount = 650
    const dustGeo = new BufferGeometry()
    const dustPositions = new Float32Array(dustCount * 3)
    for (let i = 0; i < dustCount * 3; i += 3) {
      dustPositions[i] = (Math.random() - 0.5) * 1100
      dustPositions[i + 1] = (Math.random() - 0.5) * 1100
      dustPositions[i + 2] = (Math.random() - 0.5) * 1100
    }
    dustGeo.setAttribute("position", new Float32BufferAttribute(dustPositions, 3))
    const dustMat = new PointsMaterial({
      color: 0x94a3b8,
      size: 1.1,
      transparent: true,
      opacity: 0.2,
    })
    const dustPoints = new Points(dustGeo, dustMat)
    scene.add(dustPoints)

    const raycaster = new Raycaster()
    const mouse = new Vector2()

    const updateHighlight = (targetId: string | null) => {
      const activeId = targetId || props.selectedNodeId || null

      if (!activeId) {
        for (const [id, mesh] of nodeMeshes.entries()) {
          mesh.scale.set(1, 1, 1)
          const mat = mesh.material as MeshStandardMaterial
          mat.opacity = 0.96
          const ring = hubRings.get(id)
          if (ring) {
            ring.scale.set(1, 1, 1)
            ;(ring.material as MeshBasicMaterial).opacity = 0.45
          }
        }
        for (const sprite of haloSprites.values()) {
          sprite.visible = true
        }
        for (const [id, sprite] of nodeSprites.entries()) {
          sprite.visible = defaultVisibleLabelIds.has(id)
          sprite.scale.set(18, 3.4, 1)
        }
        if (edgeColorsAttribute && originalEdgeColors) {
          edgeColorsAttribute.copyArray(originalEdgeColors)
          edgeColorsAttribute.needsUpdate = true
        }
        return
      }

      const neighbors = adjacency.get(activeId) || new Set<string>()

      for (const [id, mesh] of nodeMeshes.entries()) {
        const isSelf = id === activeId
        const isNeighbor = neighbors.has(id)
        const mat = mesh.material as MeshStandardMaterial
        const ring = hubRings.get(id)

        if (isSelf) {
          mesh.scale.set(1.45, 1.45, 1.45)
          mat.opacity = 1.0
          if (ring) {
            ring.scale.set(1.5, 1.5, 1.5)
            ;(ring.material as MeshBasicMaterial).opacity = 0.9
          }
        } else if (isNeighbor) {
          mesh.scale.set(1.2, 1.2, 1.2)
          mat.opacity = 0.95
          if (ring) {
            ring.scale.set(1.2, 1.2, 1.2)
            ;(ring.material as MeshBasicMaterial).opacity = 0.65
          }
        } else {
          mesh.scale.set(0.85, 0.85, 0.85)
          mat.opacity = 0.16
          if (ring) {
            ring.scale.set(0.85, 0.85, 0.85)
            ;(ring.material as MeshBasicMaterial).opacity = 0.08
          }
        }
      }

      for (const [id, sprite] of nodeSprites.entries()) {
        const isSelf = id === activeId
        const isNeighbor = neighbors.has(id)
        sprite.visible = isSelf || isNeighbor
        sprite.scale.set(isSelf ? 22 : 17, isSelf ? 4.2 : 3.2, 1)
      }

      for (const [id, sprite] of haloSprites.entries()) {
        sprite.visible = id === activeId || neighbors.has(id)
      }

      if (edgeColorsAttribute && originalEdgeColors) {
        const currentArr = edgeColorsAttribute.array as Float32Array
        for (const item of edgeIndexMap) {
          const connected =
            (item.src === activeId && neighbors.has(item.tgt)) ||
            (item.tgt === activeId && neighbors.has(item.src))

          const idx = item.startIndex
          for (let v = 0; v < 2; v++) {
            const offset = idx * 3 + v * 3
            if (connected) {
              currentArr[offset] = 1.0
              currentArr[offset + 1] = 0.82
              currentArr[offset + 2] = 0.28
            } else {
              currentArr[offset] = originalEdgeColors[offset] * 0.12
              currentArr[offset + 1] = originalEdgeColors[offset + 1] * 0.12
              currentArr[offset + 2] = originalEdgeColors[offset + 2] * 0.12
            }
          }
        }
        edgeColorsAttribute.needsUpdate = true
      }
    }

    let lastFlownNodeId: string | null = null
    createEffect(() => {
      const active = props.selectedNodeId || null
      updateHighlight(active)
      if (active && active !== lastFlownNodeId && nodePositions.has(active)) {
        lastFlownNodeId = active
        flyToNode(active, 800)
      } else if (!active) {
        lastFlownNodeId = null
      }
    })

    let lastSearchQuery = ""
    createEffect(() => {
      const q = (props.searchQuery || "").trim().toLowerCase()
      if (!q || q === lastSearchQuery) {
        lastSearchQuery = q
        return
      }
      lastSearchQuery = q

      for (const [id, node] of nodeDataMap.entries()) {
        if (node.label.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) {
          props.onSelectNode?.(node)
          updateHighlight(id)
          flyToNode(id, 850)
          break
        }
      }
    })

    const dragPlane = new Plane()
    const planeIntersect = new Vector3()
    let draggedNodeId: string | null = null
    let isDraggingNode = false

    const onPointerMove = (e: MouseEvent) => {
      if (!containerRef || !camera) return
      const rect = containerRef.getBoundingClientRect()
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1

      if (draggedNodeId) {
        const moveDist = Math.hypot(e.clientX - downPointerX, e.clientY - downPointerY)
        if (moveDist > 3) {
          isDraggingNode = true
        }

        raycaster.setFromCamera(mouse, camera)
        if (raycaster.ray.intersectPlane(dragPlane, planeIntersect)) {
          const mesh = nodeMeshes.get(draggedNodeId)
          if (mesh) mesh.position.copy(planeIntersect)

          const ring = hubRings.get(draggedNodeId)
          if (ring) ring.position.copy(planeIntersect)

          nodePositions.set(draggedNodeId, planeIntersect.clone())

          const sprite = nodeSprites.get(draggedNodeId)
          if (sprite && mesh) {
            const r = (mesh.geometry as SphereGeometry).parameters.radius || 2.5
            sprite.position.set(planeIntersect.x, planeIntersect.y - r - 3.2, planeIntersect.z)
          }

          const halo = haloSprites.get(draggedNodeId)
          if (halo) halo.position.copy(planeIntersect)

          if (edgeLinesMesh) {
            const posAttr = edgeLinesMesh.geometry.attributes.position as Float32BufferAttribute
            const arr = posAttr.array as Float32Array

            for (const item of edgeIndexMap) {
              if (item.src === draggedNodeId) {
                arr[item.startIndex * 3] = planeIntersect.x
                arr[item.startIndex * 3 + 1] = planeIntersect.y
                arr[item.startIndex * 3 + 2] = planeIntersect.z
              } else if (item.tgt === draggedNodeId) {
                arr[item.startIndex * 3 + 3] = planeIntersect.x
                arr[item.startIndex * 3 + 4] = planeIntersect.y
                arr[item.startIndex * 3 + 5] = planeIntersect.z
              }
            }
            posAttr.needsUpdate = true
          }
        }
        return
      }

      raycaster.setFromCamera(mouse, camera)
      const meshes = Array.from(nodeMeshes.values())
      const intersects = raycaster.intersectObjects(meshes)

      if (intersects.length > 0) {
        containerRef.style.cursor = "pointer"
        const hit = intersects[0].object as Mesh
        const hitId = hit.userData.nodeId
        if (hitId !== hoverNodeId) {
          hoverNodeId = hitId
          updateHighlight(hoverNodeId)
        }
      } else {
        containerRef.style.cursor = "grab"
        if (hoverNodeId) {
          hoverNodeId = null
          updateHighlight(props.selectedNodeId || null)
        }
      }
    }

    let downPointerX = 0
    let downPointerY = 0

    const onPointerDown = (e: MouseEvent) => {
      downPointerX = e.clientX
      downPointerY = e.clientY
      cameraAnimation = null

      if (!containerRef || !camera) return
      const rect = containerRef.getBoundingClientRect()
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1

      raycaster.setFromCamera(mouse, camera)
      const meshes = Array.from(nodeMeshes.values())
      const intersects = raycaster.intersectObjects(meshes)

      if (intersects.length > 0) {
        const hit = intersects[0].object as Mesh
        const hitId = hit.userData.nodeId
        if (hitId && nodePositions.has(hitId)) {
          draggedNodeId = hitId
          isDraggingNode = false
          if (controls) controls.enabled = false

          const nodePos = nodePositions.get(hitId)!
          const camDir = new Vector3()
          camera.getWorldDirection(camDir).negate()
          dragPlane.setFromNormalAndCoplanarPoint(camDir, nodePos)
          containerRef.style.cursor = "move"
          return
        }
      }

      if (containerRef) containerRef.style.cursor = "grabbing"
    }

    const onPointerUp = () => {
      if (draggedNodeId) {
        draggedNodeId = null
        if (controls) controls.enabled = true
      }
      if (containerRef) containerRef.style.cursor = "grab"
    }

    const onClick = (e: MouseEvent) => {
      if (!containerRef || !camera) return

      const dragDist = Math.hypot(e.clientX - downPointerX, e.clientY - downPointerY)
      if (dragDist > 5 || isDraggingNode) {
        isDraggingNode = false
        return
      }
      isDraggingNode = false

      const rect = containerRef.getBoundingClientRect()
      mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
      mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1

      raycaster.setFromCamera(mouse, camera)
      const meshes = Array.from(nodeMeshes.values())
      const intersects = raycaster.intersectObjects(meshes)

      if (intersects.length > 0) {
        const hit = intersects[0].object as Mesh
        const nodeId = hit.userData.nodeId
        if (nodeId && nodeDataMap.has(nodeId)) {
          if (props.selectedNodeId === nodeId) {
            props.onSelectNode?.(null)
            updateHighlight(null)
          } else {
            props.onSelectNode?.(nodeDataMap.get(nodeId)!)
            updateHighlight(nodeId)
            flyToNode(nodeId, 750)
          }
        }
      } else {
        props.onSelectNode?.(null)
        updateHighlight(null)
      }
    }

    containerRef.addEventListener("mousemove", onPointerMove)
    containerRef.addEventListener("mousedown", onPointerDown)
    containerRef.addEventListener("mouseup", onPointerUp)
    containerRef.addEventListener("click", onClick)

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate)

      if (cameraAnimation && camera && controls) {
        const elapsed = performance.now() - cameraAnimation.startTime
        const t = Math.min(1, elapsed / cameraAnimation.duration)
        const ease = t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2

        camera.position.lerpVectors(cameraAnimation.startCamPos, cameraAnimation.targetCamPos, ease)
        controls.target.lerpVectors(cameraAnimation.startControlsTarget, cameraAnimation.targetControlsTarget, ease)

        if (t >= 1) {
          cameraAnimation = null
        }
      }

      if (controls) {
        controls.autoRotate = Boolean(props.isAutoRotating) && !cameraAnimation
        controls.autoRotateSpeed = 0.85
        controls.update()
      }

      // Subtle orbital drift on hub rings and starfield
      for (const ring of hubRings.values()) {
        ring.rotation.z += 0.004
      }
      dustPoints.rotation.y += 0.00022
      dustPoints.rotation.x += 0.0001

      if (renderer && scene && camera) {
        renderer.render(scene, camera)
      }
    }
    animate()

    resizeObserver = new ResizeObserver(() => {
      if (!containerRef || !renderer || !camera) return
      const w = containerRef.clientWidth || 800
      const h = containerRef.clientHeight || 600
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
    })
    resizeObserver.observe(containerRef)

    onCleanup(() => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId)
      if (resizeObserver) resizeObserver.disconnect()
      containerRef?.removeEventListener("mousemove", onPointerMove)
      containerRef?.removeEventListener("mousedown", onPointerDown)
      containerRef?.removeEventListener("mouseup", onPointerUp)
      containerRef?.removeEventListener("click", onClick)
      if (renderer && renderer.domElement) {
        renderer.dispose()
        containerRef?.removeChild(renderer.domElement)
      }
    })
  })

  // Build / update 3D graph scene
  createEffect(() => {
    const currentScene = scene
    if (!currentScene) return

    const data = props.data
    const dark = props.isDark()
    const filter = props.activeFilter || "all"

    const bgHex = dark ? 0x060504 : 0xf9f6f1
    currentScene.background = new Color(bgHex)
    currentScene.fog = new FogExp2(bgHex, dark ? 0.00085 : 0.00055)

    for (const mesh of nodeMeshes.values()) {
      currentScene.remove(mesh)
      mesh.geometry.dispose()
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose())
      } else {
        mesh.material.dispose()
      }
    }
    nodeMeshes.clear()

    for (const ring of hubRings.values()) {
      currentScene.remove(ring)
      ring.geometry.dispose()
      ;(ring.material as MeshBasicMaterial).dispose()
    }
    hubRings.clear()

    for (const sprite of nodeSprites.values()) {
      currentScene.remove(sprite)
      sprite.material.dispose()
    }
    nodeSprites.clear()

    for (const halo of haloSprites.values()) {
      currentScene.remove(halo)
      halo.material.dispose()
    }
    haloSprites.clear()

    nodeDataMap.clear()
    nodePositions.clear()
    defaultVisibleLabelIds.clear()
    adjacency.clear()

    if (edgeLinesMesh) {
      currentScene.remove(edgeLinesMesh)
      edgeLinesMesh.geometry.dispose()
      ;(edgeLinesMesh.material as LineBasicMaterial).dispose()
      edgeLinesMesh = null
      edgeColorsAttribute = null
      originalEdgeColors = null
      edgeIndexMap = []
    }

    if (!data.nodes.length) return

    const filteredNodes = data.nodes.filter((node) => {
      return filter === "all" || node.data.kind === filter
    })

    const visibleNodeIds = new Set(filteredNodes.map((n) => n.data.id))

    for (const node of filteredNodes) {
      adjacency.set(node.data.id, new Set<string>())
    }
    for (const edge of data.edges) {
      if (visibleNodeIds.has(edge.data.source) && visibleNodeIds.has(edge.data.target)) {
        adjacency.get(edge.data.source)?.add(edge.data.target)
        adjacency.get(edge.data.target)?.add(edge.data.source)
      }
    }

    // Pick only the top hub nodes for default labels to prevent visual clutter
    const sortedByDegree = [...filteredNodes].sort(
      (a, b) => (b.data.degree ?? 0) - (a.data.degree ?? 0),
    )
    const maxDefaultLabels = filteredNodes.length <= 28 ? filteredNodes.length : 14
    for (let i = 0; i < Math.min(maxDefaultLabels, sortedByDegree.length); i++) {
      defaultVisibleLabelIds.add(sortedByDegree[i].data.id)
    }

    const simulatedPositions = simulate3DForceLayout(filteredNodes, data.edges, 140)

    filteredNodes.forEach((node) => {
      nodeDataMap.set(node.data.id, node.data)
      const pos = simulatedPositions.get(node.data.id) || new Vector3()
      nodePositions.set(node.data.id, pos)

      const degree = node.data.degree ?? 0
      const clusterKey = node.data.package || node.data.kind || "root"
      const colorHex = getClusterColor(clusterKey, node.data.kind)

      // Sleek, crisp node sizing instead of oversized plastic balls
      const baseRadius = Math.max(1.2, Math.min(3.8, 1.2 + Math.sqrt(degree) * 0.55))

      const sphereGeo = new SphereGeometry(baseRadius, 28, 28)
      const sphereMat = new MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: dark ? 0.55 : 0.35,
        roughness: 0.35,
        metalness: 0.18,
        transparent: true,
        opacity: 0.96,
      })

      const mesh = new Mesh(sphereGeo, sphereMat)
      mesh.position.copy(pos)
      mesh.userData = { nodeId: node.data.id }
      currentScene.add(mesh)
      nodeMeshes.set(node.data.id, mesh)

      // Orbital tech ring for major hubs
      if (degree >= 4) {
        const ringGeo = new TorusGeometry(baseRadius * 1.6, 0.14, 12, 48)
        const ringMat = new MeshBasicMaterial({
          color: colorHex,
          transparent: true,
          opacity: dark ? 0.45 : 0.35,
        })
        const ring = new Mesh(ringGeo, ringMat)
        ring.position.copy(pos)
        ring.rotation.x = Math.PI * 0.38
        ring.rotation.y = (pos.x % 3) * 0.4
        currentScene.add(ring)
        hubRings.set(node.data.id, ring)
      }

      // Soft luminous aura for hubs
      if (degree >= 3) {
        const glowTex = createGlowTexture(colorHex)
        const glowMat = new SpriteMaterial({
          map: glowTex,
          transparent: true,
          opacity: dark ? 0.48 : 0.25,
          blending: AdditiveBlending,
          depthWrite: false,
        })
        const haloSprite = new Sprite(glowMat)
        const haloScale = baseRadius * 4.4
        haloSprite.scale.set(haloScale, haloScale, 1)
        haloSprite.position.copy(pos)
        currentScene.add(haloSprite)
        haloSprites.set(node.data.id, haloSprite)
      }

      const sprite = createTextSprite(node.data.label, colorHex, dark)
      sprite.position.set(pos.x, pos.y - baseRadius - 3.2, pos.z)
      sprite.visible = defaultVisibleLabelIds.has(node.data.id)
      currentScene.add(sprite)
      nodeSprites.set(node.data.id, sprite)
    })

    // Auto-frame camera to fit the entire 3D graph cleanly without clipping
    computeFitCamera(nodePositions)
    applyFitImmediate()

    // Render 3D Neural Edges with subdued vertex colors
    const linePositions: number[] = []
    const lineColors: number[] = []
    edgeIndexMap = []

    for (const edge of data.edges) {
      const srcId = edge.data.source
      const tgtId = edge.data.target
      if (visibleNodeIds.has(srcId) && visibleNodeIds.has(tgtId)) {
        const srcPos = nodePositions.get(srcId)
        const tgtPos = nodePositions.get(tgtId)
        if (srcPos && tgtPos) {
          const startIndex = linePositions.length / 3
          edgeIndexMap.push({ src: srcId, tgt: tgtId, startIndex })

          linePositions.push(srcPos.x, srcPos.y, srcPos.z)
          linePositions.push(tgtPos.x, tgtPos.y, tgtPos.z)

          const srcNode = nodeDataMap.get(srcId)
          const tgtNode = nodeDataMap.get(tgtId)
          const c1 = new Color(
            getClusterColor(srcNode?.package || "root", srcNode?.kind),
          )
          const c2 = new Color(
            getClusterColor(tgtNode?.package || "root", tgtNode?.kind),
          )

          const blendFactor = dark ? 0.45 : 0.35
          lineColors.push(c1.r * blendFactor, c1.g * blendFactor, c1.b * blendFactor)
          lineColors.push(c2.r * blendFactor, c2.g * blendFactor, c2.b * blendFactor)
        }
      }
    }

    if (linePositions.length > 0) {
      const lineGeo = new BufferGeometry()
      lineGeo.setAttribute("position", new Float32BufferAttribute(linePositions, 3))
      edgeColorsAttribute = new Float32BufferAttribute(lineColors, 3)
      originalEdgeColors = new Float32Array(lineColors)
      lineGeo.setAttribute("color", edgeColorsAttribute)

      const lineMat = new LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: dark ? 0.34 : 0.45,
        depthWrite: false,
      })
      edgeLinesMesh = new LineSegments(lineGeo, lineMat)
      currentScene.add(edgeLinesMesh)
    }
  })

  return (
    <div class="relative w-full h-full select-none overflow-hidden">
      <div ref={containerRef} class="w-full h-full cursor-grab active:cursor-grabbing" />
      <div
        class="absolute bottom-3 left-4 z-10 pointer-events-none flex items-center gap-2 text-[10px] font-mono px-2.5 py-1 rounded-lg border backdrop-blur-md shadow-lg"
        classList={{
          "bg-[#0a0705]/85 text-[#94a3b8] border-[#291f14]": props.isDark(),
          "bg-[#faf6f0]/90 text-[#475569] border-[#ded3c3]": !props.isDark(),
        }}
      >
        <span class="inline-block w-2 h-2 rounded-full bg-[#34d399] animate-pulse" />
        <span>Drag: 3D Orbit</span>
        <span>·</span>
        <span>Scroll: Zoom</span>
        <span>·</span>
        <span>Click: Inspect Node</span>
      </div>
    </div>
  )
}
