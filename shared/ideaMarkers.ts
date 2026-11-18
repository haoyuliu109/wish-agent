export type IdeaInputBlock = { id: number; text: string; isIdea: boolean }
const marker = /^[^\S\r\n]*#灵感(?:[^\S\r\n]+|$)/u

/** Blank lines end a paragraph; a new marker also starts a new paragraph. */
export function parseIdeaBlocks(input: string): IdeaInputBlock[] {
  const blocks: IdeaInputBlock[] = []
  let lines: string[] = [], isIdea = false
  function flush() {
    const text = lines.join('\n').trim()
    if (isIdea && !text) throw new Error('#灵感 后需要填写内容；空行用于分隔不同段落。')
    if (text) blocks.push({ id: blocks.length, text, isIdea })
    lines = []; isIdea = false
  }
  for (const line of input.replaceAll('\r\n', '\n').split('\n')) {
    if (!line.trim()) { flush(); continue }
    if (marker.test(line)) { flush(); isIdea = true; lines.push(line.replace(marker, '')) }
    else lines.push(line)
  }
  flush()
  return blocks
}

export function removeIdeaMarkers(input: string) {
  return input.split('\n').map(line => line.replace(marker, '')).join('\n').trim()
}

/** Insert at the start of the paragraph containing the caret, preserving other text. */
export function insertIdeaMarker(input: string, caret: number): { text: string; caret: number } {
  const position = Math.max(0, Math.min(input.length, caret))
  let start = 0, offset = 0, previousBlank = true
  for (const line of input.split('\n')) {
    if (offset > position) break
    if (!line.trim() || previousBlank || marker.test(line)) start = offset
    previousBlank = !line.trim()
    offset += line.length + 1
  }
  if (marker.test(input.slice(start).split('\n')[0])) return { text: input, caret: position }
  start += input.slice(start).match(/^[^\S\r\n]*/u)![0].length
  return { text: input.slice(0, start) + '#灵感 ' + input.slice(start), caret: Math.max(position, start) + 4 }
}
