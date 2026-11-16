import { DatabaseSync } from 'node:sqlite'
import type { RunnableConfig } from '@langchain/core/runnables'
import {
  BaseCheckpointSaver, WRITES_IDX_MAP, compareWritesSortKeys, copyCheckpoint, writesSortKey,
  type Checkpoint, type CheckpointListOptions, type CheckpointMetadata, type CheckpointTuple, type PendingWrite,
} from '@langchain/langgraph-checkpoint'

type Row = {
  thread: string; namespace: string; id: string; parent: string | null
  checkpoint_type: string; checkpoint: Uint8Array; metadata_type: string; metadata: Uint8Array
}
type WriteRow = { task: string; path: string; idx: number; channel: string; type: string; value: Uint8Array }

/** LangGraph v4 checkpoint protocol, using the project's existing Node SQLite runtime. */
export class NodeSqliteSaver extends BaseCheckpointSaver {
  db: DatabaseSync
  constructor(path: string) {
    super()
    this.db = new DatabaseSync(path)
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS agent_checkpoints (
        thread TEXT NOT NULL, namespace TEXT NOT NULL, id TEXT NOT NULL, parent TEXT,
        checkpoint_type TEXT NOT NULL, checkpoint BLOB NOT NULL, metadata_type TEXT NOT NULL, metadata BLOB NOT NULL,
        PRIMARY KEY(thread, namespace, id)
      );
      CREATE TABLE IF NOT EXISTS agent_checkpoint_writes (
        thread TEXT NOT NULL, namespace TEXT NOT NULL, id TEXT NOT NULL, task TEXT NOT NULL,
        path TEXT NOT NULL, idx INTEGER NOT NULL, channel TEXT NOT NULL, type TEXT NOT NULL, value BLOB NOT NULL,
        PRIMARY KEY(thread, namespace, id, task, idx)
      );`)
  }
  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const { thread_id: thread, checkpoint_ns: namespace = '', checkpoint_id: id } = config.configurable ?? {}
    if (!thread) return undefined
    const row = (id
      ? this.db.prepare('SELECT * FROM agent_checkpoints WHERE thread = ? AND namespace = ? AND id = ?').get(thread, namespace, id)
      : this.db.prepare('SELECT * FROM agent_checkpoints WHERE thread = ? AND namespace = ? ORDER BY id DESC LIMIT 1').get(thread, namespace)) as Row | undefined
    if (!row) return undefined
    const checkpoint = await this.serde.loadsTyped(row.checkpoint_type, row.checkpoint) as Checkpoint
    if (checkpoint.v !== 4) throw new Error('不支持的 Agent checkpoint 版本。')
    const writes = this.db.prepare('SELECT * FROM agent_checkpoint_writes WHERE thread = ? AND namespace = ? AND id = ?')
      .all(thread, namespace, row.id) as WriteRow[]
    writes.sort((a, b) => compareWritesSortKeys(writesSortKey(a.path, a.task, a.idx), writesSortKey(b.path, b.task, b.idx)))
    return {
      config: { configurable: { thread_id: thread, checkpoint_ns: namespace, checkpoint_id: row.id } }, checkpoint,
      metadata: await this.serde.loadsTyped(row.metadata_type, row.metadata) as CheckpointMetadata,
      parentConfig: row.parent ? { configurable: { thread_id: thread, checkpoint_ns: namespace, checkpoint_id: row.parent } } : undefined,
      pendingWrites: await Promise.all(writes.map(async write => [write.task, write.channel, await this.serde.loadsTyped(write.type, write.value)] as [string, string, unknown])),
    }
  }
  async *list(config: RunnableConfig, options: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    const rows = this.db.prepare('SELECT thread, namespace, id FROM agent_checkpoints ORDER BY id DESC').all() as Pick<Row, 'thread' | 'namespace' | 'id'>[]
    let remaining = options.limit ?? Infinity
    for (const row of rows) {
      if (remaining <= 0) break
      if (config.configurable?.thread_id && row.thread !== config.configurable.thread_id) continue
      if (config.configurable?.checkpoint_ns !== undefined && row.namespace !== config.configurable.checkpoint_ns) continue
      if (options.before?.configurable?.checkpoint_id && row.id >= options.before.configurable.checkpoint_id) continue
      const tuple = await this.getTuple({ configurable: { thread_id: row.thread, checkpoint_ns: row.namespace, checkpoint_id: row.id } })
      if (!tuple || Object.entries(options.filter ?? {}).some(([key, value]) => JSON.stringify(Object.entries(tuple.metadata ?? {}).find(([name]) => name === key)?.[1]) !== JSON.stringify(value))) continue
      yield tuple
      remaining--
    }
  }
  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    const { thread_id: thread, checkpoint_ns: namespace = '', checkpoint_id: parent = null } = config.configurable ?? {}
    if (!thread) throw new Error('Agent checkpoint 缺少任务编号。')
    const [checkpointData, metadataData] = await Promise.all([this.serde.dumpsTyped(copyCheckpoint(checkpoint)), this.serde.dumpsTyped(metadata)])
    this.db.prepare('INSERT OR REPLACE INTO agent_checkpoints VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(thread, namespace, checkpoint.id, parent, checkpointData[0], checkpointData[1], metadataData[0], metadataData[1])
    return { configurable: { thread_id: thread, checkpoint_ns: namespace, checkpoint_id: checkpoint.id } }
  }
  async putWrites(config: RunnableConfig, writes: PendingWrite[], task: string, path = '') {
    const { thread_id: thread, checkpoint_ns: namespace = '', checkpoint_id: id } = config.configurable ?? {}
    if (!thread || !id) throw new Error('Agent 中间记录缺少任务或 checkpoint 编号。')
    const serialized = await Promise.all(writes.map(async ([channel, value], index) => ({ channel, index: WRITES_IDX_MAP[channel] ?? index, data: await this.serde.dumpsTyped(value) })))
    const operation = writes.every(([channel]) => channel in WRITES_IDX_MAP) ? 'REPLACE' : 'IGNORE'
    const stmt = this.db.prepare(`INSERT OR ${operation} INTO agent_checkpoint_writes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    this.db.exec('BEGIN')
    try {
      for (const write of serialized) stmt.run(thread, namespace, id, task, path, write.index, write.channel, write.data[0], write.data[1])
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
  async deleteThread(threadId: string) {
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM agent_checkpoints WHERE thread = ?').run(threadId)
      this.db.prepare('DELETE FROM agent_checkpoint_writes WHERE thread = ?').run(threadId)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }
}
