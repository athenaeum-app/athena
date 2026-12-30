import { api, type Canvas, type CanvasNode } from './api'
import { canvasStyle, connectionOf, framesOf, perimeter } from './canvasGeometry'
import { boardBounds } from './components/CanvasThumbnail'

export const exportFormats = ['SVG', 'PNG', 'PDF'] as const
type Format = typeof exportFormats[number]

// Off-screen nodes deliberately have no mounted body. Resolve the titles in
// bounded batches on demand, independent of the viewport or its lazy renders.
export async function canvasTitles(nodes: CanvasNode[]) {
    const titles = new Map<string, string>()
    const kinds = new Set(nodes.map(node => node.kind))
    const put = (kind: string, id: string, title: string) => titles.set(kind + ':' + id, title)
    if (kinds.has('canvas-ref')) {
        for (const canvas of await api.listCanvases().catch(() => []) ?? []) put('canvas-ref', canvas.id, canvas.title)
    }
    if (kinds.has('todo-ref') || kinds.has('task-ref')) {
        for (const list of await api.listTodos().catch(() => []) ?? []) {
            put('todo-ref', list.id, list.title)
            for (const item of list.items ?? []) put('task-ref', item.id, item.text)
        }
    }
    if (kinds.has('project-ref') || kinds.has('card-ref') || kinds.has('doc-ref')) {
        for (const project of await api.listProjects().catch(() => []) ?? []) {
            put('project-ref', project.id, project.title)
            for (const card of project.cards ?? []) put('card-ref', card.id, card.title)
            for (const doc of project.documents ?? []) put('doc-ref', doc.id, doc.title)
        }
    }
    const ids = Array.from(new Set(nodes.filter(node => node.kind === 'moment-ref').map(node => node.content)))
    for (let index = 0; index < ids.length; index += 6) {
        await Promise.all(ids.slice(index, index + 6).map(async id => {
            const moment = await api.getMoment(id).catch(() => null)
            if (moment) put('moment-ref', id, moment.title || moment.content.slice(0, 120))
        }))
    }
    return titles
}

export function nodeTitle(node: CanvasNode, titles: Map<string, string>) {
    if (node.kind === 'agenda-ref') return 'Agenda ' + node.content
    if (node.kind === 'image') return 'Image'
    if (!node.kind.endsWith('-ref')) return node.content || node.kind
    return titles.get(node.kind + ':' + node.content) || node.kind.slice(0, -4)
}

function escapeXML(value: string) {
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

async function imageSource(content: string) {
    if (!/^\/api\/v1\/assets\/[a-zA-Z0-9-]+$/.test(content)) return
    const response = await fetch(content)
    if (!response.ok) return
    const blob = await response.blob()
    if (!/^image\/(png|jpeg|gif|webp|avif)$/.test(blob.type)) return
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onerror = () => reject(reader.error)
        reader.onload = () => resolve(String(reader.result))
        reader.readAsDataURL(blob)
    })
}

export async function canvasSVG(canvas: Canvas, titles: Map<string, string>) {
    const bounds = boardBounds(canvas.nodes)
    if (!bounds) throw new Error('Empty canvas')
    const width = Math.ceil(bounds.w + 128)
    const height = Math.ceil(bounds.h + 152)
    const output = [
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${bounds.x - 64} ${bounds.y - 88} ${width} ${height}" font-family="sans-serif" font-size="14" fill="#213043">`,
        `<title>${escapeXML(canvas.title)}</title>`,
        `<rect x="${bounds.x - 64}" y="${bounds.y - 88}" width="${width}" height="${height}" fill="#fff"/>`,
        '<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#53657a"/></marker></defs>',
    ]
    for (const frame of framesOf(canvas.nodes)) {
        output.push(`<rect x="${frame.x}" y="${frame.y}" width="${frame.w}" height="${frame.h}" rx="12" fill="#eff5fa" stroke="#a3b6c9"/>`,
            `<text x="${frame.x + 15}" y="${frame.y + 26}" font-weight="bold">${escapeXML(frame.name)}</text>`)
    }
    const nodes = new Map(canvas.nodes.map(node => [node.id, node]))
    for (const edge of canvas.edges) {
        const from = nodes.get(edge.from_node)
        const to = nodes.get(edge.to_node)
        if (!from || !to) continue
        const start = perimeter(from, to)
        const end = perimeter(to, from)
        const { label, color, dashed, arrow } = connectionOf(from, edge.id)
        const head = arrow === 'forward' || arrow === 'both' ? 'marker-end="url(#arrow)"' : ''
        const tail = arrow === 'reverse' || arrow === 'both' ? 'marker-start="url(#arrow)"' : ''
        output.push(`<line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}" stroke="${color}" stroke-width="2" stroke-dasharray="${dashed ? '6 4' : 'none'}" ${head} ${tail}/>`)
        if (label) output.push(`<text x="${(start.x + end.x) / 2}" y="${(start.y + end.y) / 2 - 6}" text-anchor="middle" stroke="white" stroke-width="4" paint-order="stroke">${escapeXML(label)}</text>`)
    }
    for (const [index, node] of [...canvas.nodes].sort((left, right) => left.z_order - right.z_order).entries()) {
        const { x, y, w, h } = node
        const color = canvasStyle(node).color
        const fill = color && /^#[0-9a-f]{6}$/i.test(color) ? color : '#f8fafc'
        const rgb = parseInt(fill.slice(1), 16)
        const light = (rgb >> 16) * 0.21 + ((rgb >> 8) & 255) * 0.72 + (rgb & 255) * 0.07 > 140
        output.push(`<g transform="translate(${x} ${y})"><clipPath id="node${index}"><rect width="${w}" height="${h}" rx="8"/></clipPath>`,
            `<rect width="${w}" height="${h}" rx="8" fill="${fill}" stroke="#91a1b6"/><g clip-path="url(#node${index})" fill="${light ? '#213043' : '#fff'}">`)
        const image = node.kind === 'image' && await imageSource(node.content).catch(() => undefined)
        if (image) {
            output.push(`<image href="${image}" width="${w}" height="${h}"/>`)
        } else {
            const length = Math.max(1, Math.floor((w - 22) / 8))
            const lines = nodeTitle(node, titles).split('\n').flatMap(line => line.match(new RegExp('.{1,' + length + '}', 'gu')) || [''])
            lines.slice(0, Math.max(1, Math.floor((h - 10) / 19))).forEach((line, row) => {
                output.push(`<text x="11" y="${22 + row * 19}">${escapeXML(line)}</text>`)
            })
        }
        output.push('</g></g>')
    }
    return { blob: new Blob([...output, '</svg>'], { type: 'image/svg+xml' }), width, height }
}

// A one-page PDF can embed the browser's JPEG verbatim. Byte offsets include
// the binary stream and the cross-reference table is indexed from object 0.
export function imagePDF(jpeg: Blob, width: number, height: number) {
    const parts: BlobPart[] = ['%PDF-1.4\n']
    const offsets = ['0000000000 65535 f \n']
    const object = (...body: BlobPart[]) => {
        const index = offsets.length
        offsets.push(String(new Blob(parts).size).padStart(10, '0') + ' 00000 n \n')
        parts.push(index + ' 0 obj\n', ...body, '\nendobj\n')
    }
    object('<< /Type /Catalog /Pages 2 0 R >>')
    object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
    object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Image 4 0 R >> >> /Contents 5 0 R >>`)
    object(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>\nstream\n`, jpeg, '\nendstream')
    const commands = `q ${width} 0 0 ${height} 0 0 cm /Image Do Q\n`
    object(`<< /Length ${commands.length} >>\nstream\n${commands}endstream`)
    const start = new Blob(parts).size
    return new Blob([...parts, 'xref\n0 6\n', ...offsets, `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`], { type: 'application/pdf' })
}

export async function downloadCanvas(canvas: Canvas, format: Format, titles: Map<string, string>) {
    const svg = await canvasSVG(canvas, titles)
    let blob = svg.blob
    if (format !== 'SVG') {
        const canvasElement = document.createElement('canvas')
        const scale = Math.min(2, 4096 / Math.max(svg.width, svg.height))
        canvasElement.width = Math.max(1, Math.round(svg.width * scale))
        canvasElement.height = Math.max(1, Math.round(svg.height * scale))
        const context = canvasElement.getContext('2d')
        if (!context) throw new Error('Canvas unavailable')
        const image = new Image()
        image.src = URL.createObjectURL(blob)
        try {
            await image.decode()
            context.drawImage(image, 0, 0, canvasElement.width, canvasElement.height)
        } finally {
            URL.revokeObjectURL(image.src)
        }
        blob = await new Promise<Blob>((resolve, reject) => canvasElement.toBlob(
            data => data ? resolve(data) : reject(new Error('Could not encode image')),
            format === 'PNG' ? 'image/png' : 'image/jpeg', 0.94))
        if (format === 'PDF') blob = imagePDF(blob, canvasElement.width, canvasElement.height)
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = (canvas.title || 'Canvas') + '.' + format.toLowerCase()
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
