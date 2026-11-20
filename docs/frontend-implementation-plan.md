# 灵感集功能前端实现技术方案

## 一、技术概览

### 1.1 实现范围
- Phase 3: 基础UI（灵感集列表、视图切换、新建灵感表单增强）
- Phase 4: 灵感移动功能

### 1.2 技术栈
- React 18 + TypeScript
- 现有状态管理：`useState` hooks
- 现有API调用模式：`api<T>(path, options)` helper
- 样式：CSS文件（App.css）

### 1.3 核心文件
- `src/IdeaGraphPage.tsx` - 主要修改文件
- `src/api.ts` - 新增API函数
- `shared/ideas.ts` - 类型已就绪

## 二、API层扩展 (src/api.ts)

### 2.1 新增API函数

```typescript
// 获取灵感集列表
export async function getCollections(): Promise<{ collections: IdeaCollection[] }> {
  return api<{ collections: IdeaCollection[] }>('/idea-collections')
}

// 创建灵感集
export async function createCollection(data: { name: string; description?: string }): Promise<{ collection: IdeaCollection }> {
  return api<{ collection: IdeaCollection }>('/idea-collections', { method: 'POST', body: data })
}

// 更新灵感集
export async function updateCollection(id: string, data: { name?: string; description?: string }): Promise<{ collection: IdeaCollection }> {
  return api<{ collection: IdeaCollection }>(`/idea-collections/${encodeURIComponent(id)}`, { method: 'PATCH', body: data })
}

// 删除灵感集
export async function deleteCollection(id: string): Promise<void> {
  return api<void>(`/idea-collections/${encodeURIComponent(id)}`, { method: 'DELETE', body: {} })
}

// 移动灵感
export async function moveIdea(ideaId: string, collectionId: string | null): Promise<void> {
  return api<void>(`/ideas/${encodeURIComponent(ideaId)}/move`, { method: 'POST', body: { collectionId } })
}

// 获取灵感图谱（增加collectionId参数）
export async function getIdeaGraph(collectionId?: string | null): Promise<IdeaGraph> {
  const query = collectionId === null ? '?collectionId=all' : (collectionId ? `?collectionId=${encodeURIComponent(collectionId)}` : '')
  return api<IdeaGraph>(`/ideas${query}`)
}

// 创建灵感（增加collectionId参数）
export async function createIdea(data: { title: string; content: string; tags: string[]; collectionId?: string | null }): Promise<{ idea: Idea }> {
  return api<{ idea: Idea }>('/ideas', { method: 'POST', body: data })
}

// 导入愿望（增加collectionId参数）
export async function importWish(data: { entryId: number; collectionId?: string | null }): Promise<{ idea: Idea }> {
  return api<{ idea: Idea }>('/ideas/import', { method: 'POST', body: data })
}
```

## 三、IdeaGraphPage.tsx 状态管理变更

### 3.1 新增状态变量

```typescript
// 当前视图：undefined=未归档，null=全部，string=特定灵感集ID
const [currentView, setCurrentView] = useState<string | null | undefined>(undefined)

// 是否显示新建灵感集对话框
const [showNewCollectionDialog, setShowNewCollectionDialog] = useState(false)

// 是否显示编辑灵感集对话框
const [editingCollection, setEditingCollection] = useState<IdeaCollection | null>(null)

// 是否显示移动灵感对话框
const [movingIdeaId, setMovingIdeaId] = useState<string | null>(null)

// 灵感集列表折叠状态
const [collectionsExpanded, setCollectionsExpanded] = useState(true)
```

### 3.2 修改现有load函数

```typescript
async function load() {
  setLoading(true)
  setError(null)
  try {
    const data = await getIdeaGraph(currentView)
    setGraph(data)
    // 清空当前选中（视图切换时）
    setSelected(null)
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '加载失败')
  } finally {
    setLoading(false)
  }
}

// 依赖currentView变化时重新加载
useEffect(() => {
  load()
}, [currentView])
```

## 四、UI组件结构

### 4.1 左侧面板布局（插入到搜索框上方）

```tsx
{/* 视图切换器 */}
<div className="view-switcher">
  <div className="view-section">
    <button
      className={currentView === undefined ? 'view-item active' : 'view-item'}
      onClick={() => setCurrentView(undefined)}
    >
      <span className="view-icon">📥</span>
      <span className="view-name">未归档</span>
      <span className="view-count">({graph.ideas.filter(i => i.collectionId === null).length})</span>
    </button>
  </div>

  <div className="collection-section">
    <div className="section-header">
      <button
        className="expand-toggle"
        onClick={() => setCollectionsExpanded(!collectionsExpanded)}
      >
        {collectionsExpanded ? '▼' : '▶'}
      </button>
      <span className="section-title">灵感集</span>
      <button
        className="new-collection-btn"
        onClick={() => setShowNewCollectionDialog(true)}
        title="新建灵感集"
      >
        +
      </button>
    </div>

    {collectionsExpanded && (
      <div className="collection-list">
        {graph.collections.length === 0 ? (
          <div className="empty-hint">暂无灵感集</div>
        ) : (
          graph.collections.map(col => (
            <div key={col.id} className="collection-item-wrapper">
              <button
                className={currentView === col.id ? 'view-item active' : 'view-item'}
                onClick={() => setCurrentView(col.id)}
              >
                <span className="view-icon">📁</span>
                <span className="view-name">{col.name}</span>
                <span className="view-count">
                  ({graph.ideas.filter(i => i.collectionId === col.id).length})
                </span>
              </button>
              <button
                className="collection-menu-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  setEditingCollection(col)
                }}
                title="编辑或删除"
              >
                ⋮
              </button>
            </div>
          ))
        )}
      </div>
    )}
  </div>
</div>

{/* 当前视图提示 */}
<div className="current-view-label">
  当前视图：
  {currentView === undefined ? '未归档' :
   currentView === null ? '全部灵感' :
   graph.collections.find(c => c.id === currentView)?.name ?? '未知'}
</div>
```

### 4.2 新建灵感表单增强

在现有表单中增加归档选择：

```tsx
{/* 在tags输入框下方插入 */}
<div className="form-row">
  <label htmlFor="collection-select">归档到：</label>
  <select
    id="collection-select"
    value={newIdeaCollection ?? ''}
    onChange={e => setNewIdeaCollection(e.target.value || null)}
  >
    <option value="">未归档（默认）</option>
    {graph.collections.map(col => (
      <option key={col.id} value={col.id}>{col.name}</option>
    ))}
  </select>
</div>
```

修改提交逻辑：

```typescript
const [newIdeaCollection, setNewIdeaCollection] = useState<string | null>(null)

async function handleCreateIdea() {
  try {
    const result = await createIdea({
      title: newTitle,
      content: newContent,
      tags: newTags,
      collectionId: newIdeaCollection
    })
    // 如果归档到了其他灵感集，提示切换视图
    if (newIdeaCollection && newIdeaCollection !== currentView) {
      // 可选：自动切换到对应视图
      // setCurrentView(newIdeaCollection)
      alert(`灵感已创建并归档到"${graph.collections.find(c => c.id === newIdeaCollection)?.name}"`)
    }
    // 清空表单
    setNewTitle('')
    setNewContent('')
    setNewTags([])
    setNewIdeaCollection(null)
    // 重新加载
    load()
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '创建失败')
  }
}
```

### 4.3 新建灵感集对话框组件

```tsx
{showNewCollectionDialog && (
  <div className="dialog-overlay" onClick={() => setShowNewCollectionDialog(false)}>
    <div className="dialog-box" onClick={e => e.stopPropagation()}>
      <h3>新建灵感集</h3>
      <div className="dialog-form">
        <div className="form-row">
          <label>名称（必填，1-50字）：</label>
          <input
            type="text"
            maxLength={50}
            value={newCollectionName}
            onChange={e => setNewCollectionName(e.target.value)}
            placeholder="例如：前端重构项目"
          />
        </div>
        <div className="form-row">
          <label>描述（可选，最多500字）：</label>
          <textarea
            maxLength={500}
            value={newCollectionDesc}
            onChange={e => setNewCollectionDesc(e.target.value)}
            placeholder="记录这个灵感集的用途..."
            rows={3}
          />
        </div>
      </div>
      <div className="dialog-actions">
        <button onClick={() => setShowNewCollectionDialog(false)}>取消</button>
        <button
          onClick={handleCreateCollection}
          disabled={!newCollectionName.trim()}
        >
          创建
        </button>
      </div>
    </div>
  </div>
)}
```

处理函数：

```typescript
const [newCollectionName, setNewCollectionName] = useState('')
const [newCollectionDesc, setNewCollectionDesc] = useState('')

async function handleCreateCollection() {
  try {
    await createCollection({
      name: newCollectionName.trim(),
      description: newCollectionDesc.trim()
    })
    setShowNewCollectionDialog(false)
    setNewCollectionName('')
    setNewCollectionDesc('')
    load() // 重新加载以获取新灵感集
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '创建灵感集失败')
  }
}
```

### 4.4 编辑/删除灵感集对话框

```tsx
{editingCollection && (
  <div className="dialog-overlay" onClick={() => setEditingCollection(null)}>
    <div className="dialog-box" onClick={e => e.stopPropagation()}>
      <h3>编辑灵感集</h3>
      <div className="dialog-form">
        <div className="form-row">
          <label>名称：</label>
          <input
            type="text"
            maxLength={50}
            value={editCollectionName}
            onChange={e => setEditCollectionName(e.target.value)}
          />
        </div>
        <div className="form-row">
          <label>描述：</label>
          <textarea
            maxLength={500}
            value={editCollectionDesc}
            onChange={e => setEditCollectionDesc(e.target.value)}
            rows={3}
          />
        </div>
      </div>
      <div className="dialog-actions">
        <button
          className="danger-btn"
          onClick={handleDeleteCollection}
        >
          删除灵感集
        </button>
        <div className="spacer"></div>
        <button onClick={() => setEditingCollection(null)}>取消</button>
        <button onClick={handleUpdateCollection}>保存</button>
      </div>
    </div>
  </div>
)}
```

处理函数：

```typescript
const [editCollectionName, setEditCollectionName] = useState('')
const [editCollectionDesc, setEditCollectionDesc] = useState('')

// 当editingCollection变化时更新表单
useEffect(() => {
  if (editingCollection) {
    setEditCollectionName(editingCollection.name)
    setEditCollectionDesc(editingCollection.description)
  }
}, [editingCollection])

async function handleUpdateCollection() {
  if (!editingCollection) return
  try {
    await updateCollection(editingCollection.id, {
      name: editCollectionName.trim(),
      description: editCollectionDesc.trim()
    })
    setEditingCollection(null)
    load()
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '更新灵感集失败')
  }
}

async function handleDeleteCollection() {
  if (!editingCollection) return
  const ideaCount = graph.ideas.filter(i => i.collectionId === editingCollection.id).length
  const confirmed = window.confirm(
    `确定要删除灵感集"${editingCollection.name}"吗？\n` +
    `其中的 ${ideaCount} 条灵感将回归未归档状态。`
  )
  if (!confirmed) return

  try {
    await deleteCollection(editingCollection.id)
    setEditingCollection(null)
    // 如果当前视图就是被删除的灵感集，切换到未归档
    if (currentView === editingCollection.id) {
      setCurrentView(undefined)
    }
    load()
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '删除灵感集失败')
  }
}
```

### 4.5 灵感详情面板增加移动功能

在灵感详情区域增加移动按钮和所属显示：

```tsx
{/* 在删除按钮旁边增加 */}
<div className="idea-detail-header">
  <span className="idea-collection-badge">
    {selectedIdea.collectionId === null
      ? '📥 未归档'
      : `📁 ${graph.collections.find(c => c.id === selectedIdea.collectionId)?.name ?? '未知灵感集'}`
    }
  </span>
  <div className="idea-actions">
    <button onClick={() => setMovingIdeaId(selectedIdea.id)}>移动到...</button>
    <button onClick={() => handleDeleteIdea(selectedIdea.id)}>删除</button>
  </div>
</div>
```

移动对话框：

```tsx
{movingIdeaId && (
  <div className="dialog-overlay" onClick={() => setMovingIdeaId(null)}>
    <div className="dialog-box small" onClick={e => e.stopPropagation()}>
      <h3>移动灵感</h3>
      <div className="move-options">
        <button
          className={moveTarget === null ? 'move-option active' : 'move-option'}
          onClick={() => setMoveTarget(null)}
        >
          📥 未归档
        </button>
        {graph.collections.map(col => (
          <button
            key={col.id}
            className={moveTarget === col.id ? 'move-option active' : 'move-option'}
            onClick={() => setMoveTarget(col.id)}
          >
            📁 {col.name}
          </button>
        ))}
      </div>
      <div className="dialog-actions">
        <button onClick={() => setMovingIdeaId(null)}>取消</button>
        <button onClick={handleMoveIdea}>确认移动</button>
      </div>
    </div>
  </div>
)}
```

处理函数：

```typescript
const [moveTarget, setMoveTarget] = useState<string | null>(null)

async function handleMoveIdea() {
  if (!movingIdeaId) return

  try {
    await moveIdea(movingIdeaId, moveTarget)

    // 如果移出了当前视图，清空选中
    const idea = graph.ideas.find(i => i.id === movingIdeaId)
    if (idea) {
      const movedOut = (currentView === undefined && moveTarget !== null) ||
                       (currentView && currentView !== moveTarget)
      if (movedOut) {
        setSelected(null)
        alert(`已移动到"${moveTarget === null ? '未归档' : graph.collections.find(c => c.id === moveTarget)?.name}"`)
      }
    }

    setMovingIdeaId(null)
    setMoveTarget(null)
    load()
  } catch (e) {
    setError(e instanceof ApiError ? e.message : '移动失败')
  }
}
```

## 五、样式扩展 (src/App.css)

### 5.1 视图切换器样式

```css
.view-switcher {
  margin-bottom: 1rem;
  padding: 0.5rem;
  background: var(--surface);
  border-radius: 8px;
}

.view-section, .collection-section {
  margin-bottom: 0.5rem;
}

.section-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.expand-toggle {
  background: none;
  border: none;
  cursor: pointer;
  padding: 0;
  font-size: 0.7rem;
}

.section-title {
  flex: 1;
}

.new-collection-btn {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  background: var(--primary);
  color: white;
  border: none;
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}

.view-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem;
  background: none;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  text-align: left;
  transition: background 0.2s;
}

.view-item:hover {
  background: var(--hover);
}

.view-item.active {
  background: var(--primary-light);
  font-weight: 600;
}

.view-icon {
  font-size: 1rem;
}

.view-name {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.view-count {
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.collection-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.collection-item-wrapper {
  position: relative;
  display: flex;
  align-items: center;
}

.collection-item-wrapper .view-item {
  flex: 1;
}

.collection-menu-btn {
  position: absolute;
  right: 0.5rem;
  width: 24px;
  height: 24px;
  background: none;
  border: none;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.2s;
}

.collection-item-wrapper:hover .collection-menu-btn {
  opacity: 1;
}

.empty-hint {
  padding: 0.5rem 1rem;
  font-size: 0.85rem;
  color: var(--text-secondary);
  font-style: italic;
}

.current-view-label {
  padding: 0.5rem;
  font-size: 0.85rem;
  color: var(--text-secondary);
  border-top: 1px solid var(--border);
  margin-top: 0.5rem;
}
```

### 5.2 对话框样式

```css
.dialog-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}

.dialog-box {
  background: var(--surface);
  border-radius: 12px;
  padding: 1.5rem;
  min-width: 400px;
  max-width: 90vw;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
}

.dialog-box.small {
  min-width: 300px;
}

.dialog-box h3 {
  margin: 0 0 1rem 0;
}

.dialog-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  margin-bottom: 1.5rem;
}

.dialog-form .form-row {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.dialog-form label {
  font-size: 0.9rem;
  font-weight: 500;
}

.dialog-form input,
.dialog-form textarea {
  padding: 0.5rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  font-family: inherit;
}

.dialog-actions {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
}

.dialog-actions .spacer {
  flex: 1;
}

.dialog-actions button {
  padding: 0.5rem 1rem;
  border-radius: 6px;
  border: none;
  cursor: pointer;
  font-weight: 500;
}

.dialog-actions button:first-child {
  background: var(--surface-secondary);
}

.dialog-actions button:last-child {
  background: var(--primary);
  color: white;
}

.dialog-actions button.danger-btn {
  background: var(--error);
  color: white;
}

.dialog-actions button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.move-options {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 1rem;
}

.move-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.75rem;
  background: var(--surface-secondary);
  border: 2px solid transparent;
  border-radius: 8px;
  cursor: pointer;
  text-align: left;
  transition: all 0.2s;
}

.move-option:hover {
  border-color: var(--primary-light);
}

.move-option.active {
  border-color: var(--primary);
  background: var(--primary-light);
}

.idea-detail-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 1rem;
  padding-bottom: 0.5rem;
  border-bottom: 1px solid var(--border);
}

.idea-collection-badge {
  font-size: 0.85rem;
  color: var(--text-secondary);
}

.idea-actions {
  display: flex;
  gap: 0.5rem;
}
```

## 六、实现步骤

### Phase 3: 基础UI (3-4小时)
1. ✅ 类型定义（已完成）
2. 在 `src/api.ts` 中添加所有API函数 (30分钟)
3. 在 `IdeaGraphPage.tsx` 中添加状态变量 (15分钟)
4. 实现视图切换器UI (45分钟)
5. 实现新建灵感集对话框 (30分钟)
6. 实现编辑/删除灵感集对话框 (45分钟)
7. 增强新建灵感表单（归档选择） (30分钟)
8. 添加样式 (45分钟)

### Phase 4: 灵感移动功能 (1-2小时)
9. 在灵感详情区增加所属显示和移动按钮 (20分钟)
10. 实现移动对话框 (40分钟)
11. 处理移动后的视图状态更新 (30分钟)
12. 添加移动相关样式 (30分钟)

### Phase 5: 测试和优化 (2-3小时)
13. 手动测试所有交互流程
14. 修复发现的bug
15. 优化用户体验细节（加载状态、错误提示等）

## 七、注意事项

### 7.1 状态同步
- 任何修改操作后调用 `load()` 重新加载数据
- 视图切换时清空选中节点：`setSelected(null)`
- 删除当前视图的灵感集后，自动切回未归档

### 7.2 用户体验
- 移动灵感后给出明确提示
- 删除灵感集前确认，显示影响的灵感数量
- 对话框点击外部区域关闭
- 表单验证：名称不能为空，字数限制

### 7.3 边界情况
- 空灵感集显示 (0)
- 未归档区域为空时正常显示
- 移动到当前所在灵感集时幂等（后端已处理）
- 灵感集名称过长时截断显示

### 7.4 兼容性
- "我的灵感集"功能（勾选生成方案）保持不变
- 现有的搜索、分析、确认关联功能不受影响
- 只在当前视图中操作灵感

## 八、后续优化方向

1. **批量移动**：多选灵感批量移动
2. **拖拽移动**：拖拽灵感节点到左侧灵感集
3. **快捷键**：Ctrl+1/2/3 快速切换视图
4. **颜色标识**：为灵感集分配颜色，节点显示归属色
5. **统计面板**：显示各灵感集的灵感数、关联数统计
6. **导出功能**：导出某个灵感集为markdown
7. **搜索增强**：搜索时可选范围（当前视图/全部）
