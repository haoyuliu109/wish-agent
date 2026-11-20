export type IdeaInputBlock = { id: number; text: string; isIdea: boolean; collectionName?: string }
const marker = /^[^\S\r\n]*#灵感(?:[^\S\r\n]+|$)/u
const collectionMarkerStart = /^[^\S\r\n]*#灵感[^\S\r\n]*\[/u
const collectionMarker = /^[^\S\r\n]*#灵感[^\S\r\n]*\[([^[\]\r\n]*)\](?![[\]])[^\S\r\n]*/u

function readMarker(line: string) {
  const isCollection = collectionMarkerStart.test(line)
  const match = line.match(isCollection ? collectionMarker : marker)
  if (!match) {
    if (isCollection) throw new Error('归档标记格式不正确，请使用 #灵感[灵感集名称] 内容，集合名称需用完整的英文方括号包围。')
    return null
  }
  const collectionName = match[1]?.trim()
  if (collectionName !== undefined && (!collectionName || collectionName.length > 50)) {
    throw new Error('灵感集名称需为 1–50 字。')
  }
  return { prefix: match[0], collectionName }
}

/** Blank lines end a paragraph; a new marker also starts a new paragraph. */
export function parseIdeaBlocks(input: string): IdeaInputBlock[] {
  const blocks: IdeaInputBlock[] = []
  let lines: string[] = [], isIdea = false
  let collectionName: string | undefined
  function flush() {
    const text = lines.join('\n').trim()
    if (isIdea && !text) throw new Error('#灵感 后需要填写内容；空行用于分隔不同段落。')
    if (text) blocks.push({ id: blocks.length, text, isIdea, ...(collectionName === undefined ? {} : { collectionName }) })
    lines = []; isIdea = false; collectionName = undefined
  }
  for (const line of input.replaceAll('\r\n', '\n').split('\n')) {
    if (!line.trim()) { flush(); continue }
    const marked = readMarker(line)
    if (marked) { flush(); isIdea = true; collectionName = marked.collectionName; lines.push(line.slice(marked.prefix.length)) }
    else lines.push(line)
  }
  flush()
  return blocks
}

export function removeIdeaMarkers(input: string) {
  return input.replaceAll('\r\n', '\n').split('\n').map(line => {
    const marked = readMarker(line)
    return marked ? line.slice(marked.prefix.length) : line
  }).join('\n').trim()
}

/** Insert at the start of the paragraph containing the caret, preserving other text. */
export function insertIdeaMarker(input: string, caret: number): { text: string; caret: number } {
  const position = Math.max(0, Math.min(input.length, caret))
  let start = 0, offset = 0, previousBlank = true
  for (const line of input.split('\n')) {
    if (offset > position) break
    if (!line.trim() || previousBlank || marker.test(line) || collectionMarkerStart.test(line)) start = offset
    previousBlank = !line.trim()
    offset += line.length + 1
  }
  const firstLine = input.slice(start).split('\n')[0]!
  if (marker.test(firstLine) || collectionMarkerStart.test(firstLine)) return { text: input, caret: position }
  start += input.slice(start).match(/^[^\S\r\n]*/u)![0].length
  return { text: input.slice(0, start) + '#灵感 ' + input.slice(start), caret: Math.max(position, start) + 4 }
}
