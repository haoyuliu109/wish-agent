# 灵感集归档功能开发方案

## 需求概述

将灵感分为两类：
1. **未归档灵感**：默认存储区，Agent在其中自动寻找关联
2. **归档灵感**：用户主动归档到"灵感集"，灵感集通常对应用户正在工作的项目，Agent只在同一灵感集内建立关联

## 一、数据库变更

### 1.1 新增表：`idea_collections`

```sql
CREATE TABLE idea_collections (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, name)
);
CREATE INDEX idx_collections_owner ON idea_collections(user_id, created_at, id);
```

- `name`：灵感集名称，同一用户不能重复（1-50字）
- `description`：可选描述（0-500字）

### 1.2 修改表：`ideas`

```sql
ALTER TABLE ideas ADD COLUMN collection_id TEXT REFERENCES idea_collections(id) ON DELETE SET NULL;
CREATE INDEX idx_ideas_collection ON ideas(user_id, collection_id, created_at, id);
```

- `collection_id`：NULL表示未归档，非NULL表示归档到某个灵感集
- 删除灵感集时，其中的灵感回归未归档状态（ON DELETE SET NULL）

### 1.3 迁移到 v11

- 现有灵感的`collection_id`默认为NULL（未归档）
- 保持向后兼容

## 二、API接口变更

### 2.1 新增接口

| 接口 | 方法 | 功能 |
|---|---|---|
| `/api/idea-collections` | GET | 获取当前用户所有灵感集列表 |
| `/api/idea-collections` | POST | 创建灵感集 `{ name, description? }` |
| `/api/idea-collections/:id` | PATCH | 修改灵感集 `{ name?, description? }` |
| `/api/idea-collections/:id` | DELETE | 删除灵感集（灵感回归未归档） |
| `/api/ideas/:id/move` | POST | 移动灵感 `{ collectionId: string \| null }` |

### 2.2 修改接口

#### `GET /api/ideas`
**变更前**：返回所有灵感和关联
```typescript
{ ideas: Idea[], edges: IdeaEdge[], modelConfigured: boolean }
```

**变更后**：增加过滤参数和灵感集列表
```typescript
// Query参数: ?collectionId=xxx （不传=返回未归档，传"all"=返回全部）
{
  ideas: Idea[],  // 过滤后的灵感
  edges: IdeaEdge[],  // 只返回该范围内的关联
  collections: IdeaCollection[],  // 用户所有灵感集
  modelConfigured: boolean
}
```

#### `POST /api/ideas`
**变更**：body增加可选字段
```typescript
{ title, content, tags, collectionId?: string | null }
```
- 不传或传null → 未归档
- 传collectionId → 归档到指定灵感集（需验证归属）

#### `POST /api/ideas/import`
**变更**：同样支持collectionId
```typescript
{ entryId: number, collectionId?: string | null }
```

## 三、Agent行为变更

### 3.1 关联分析范围限制

**当前**：`analyze()`从全部灵感中选取40条候选

**变更后**：
```typescript
// 未归档灵感：在所有未归档灵感中找候选
const candidates = all.filter(item =>
  item.id !== row.id &&
  item.collection_id === null  // 只看未归档
)

// 归档灵感：只在同一灵感集内找候选
const candidates = all.filter(item =>
  item.id !== row.id &&
  item.collection_id === row.collection_id  // 同一灵感集
)
```

### 3.2 提示词调整

在system prompt中明确：
- 未归档灵感：候选来自"全部未归档灵感"
- 归档灵感：候选来自"[灵感集名称]内的其他灵感"

## 四、前端界面变更

### 4.1 灵感图谱页面布局调整

```
┌─────────────────────────────────────────────────────┐
│ ← 返回    灵感图谱                                   │
├─────────────────────────────────────────────────────┤
│                                                       │
│  [切换视图]                                          │
│  ○ 未归档 (23)                                       │
│  ○ 前端重构项目 (8)                                  │
│  ○ 阅读助手想法 (5)                                  │
│  [+ 新建灵感集]                                      │
│                                                       │
│  ┌─ 当前视图：未归档 ──────────────────┐            │
│  │ [搜索框]                              │            │
│  │                                       │            │
│  │ 灵感列表...                           │            │
│  └───────────────────────────────────────┘            │
│                                                       │
│  [画布区域 - 显示当前视图的图谱]                     │
│                                                       │
└─────────────────────────────────────────────────────┘
```

### 4.2 新增功能点

**左侧面板**：
- 灵感集列表（可折叠）
- 点击切换视图，重新加载该范围的图谱
- 右键菜单：重命名、删除灵感集
- 未归档显示数量

**灵感详情**：
- 显示所属灵感集（未归档/[集合名称]）
- 新增"移动到..."按钮
  - 弹出选择器：未归档/灵感集列表
  - 移动后刷新图谱

**新建灵感表单**：
- 增加下拉选择器："归档到"
- 选项：未归档（默认）/ 灵感集列表 / + 新建灵感集

**新建灵感集对话框**：
- 名称（必填，1-50字）
- 描述（可选，0-500字）

**原"我的灵感集"功能保持不变**：
- 用户仍然从当前视图的图谱中手动勾选1-8条灵感
- 填写开发目标生成方案
- 只是现在这些灵感可能来自某个特定灵感集，更聚焦项目

### 4.3 交互细节

1. **视图切换**：
   - 切换视图时清空选中节点
   - 清空"我的灵感集"勾选（或保持跨视图？待定）

2. **移动灵感**：
   - 移出当前视图后，该节点从画布消失
   - 提示"已移动到[目标]"

3. **删除灵感集**：
   - 确认提示："将删除灵感集，其中X条灵感将回归未归档"
   - 删除后自动切换到"未归档"视图

## 五、开发步骤

### Phase 1：数据库和API基础（后端）
1. 修改`server/ideas.ts`：增加迁移v11，创建collection表和索引
2. 实现collection CRUD接口
3. 修改`GET /api/ideas`：支持collectionId过滤，返回collections
4. 修改`POST /api/ideas`和`POST /api/ideas/import`：支持collectionId
5. 新增`POST /api/ideas/:id/move`接口
6. 修改`analyze()`函数：限制候选范围
7. 更新TypeScript类型定义

### Phase 2：后端测试
8. 更新`server/agent/ideas.test.ts`：覆盖collection场景
9. 测试数据隔离：未归档/不同灵感集的关联分析

### Phase 3：前端基础功能
10. 更新`shared/ideas.ts`：新增IdeaCollection类型
11. 修改`IdeaGraphPage.tsx`：
    - 增加视图切换状态
    - 实现collection列表UI
    - 修改load()调用，传递collectionId参数
12. 新建灵感表单增加归档选择器
13. 实现灵感集CRUD对话框

### Phase 4：移动和详情
14. 灵感详情增加"移动到..."功能
15. 实现视图切换时的状态清理逻辑

### Phase 5：前端测试和验收
16. 更新`tests/ideas.frontend.test.mjs`
17. 手动验收：创建灵感集、归档、移动、关联分析、生成方案

## 六、边界情况处理

| 场景 | 行为 |
|---|---|
| 删除灵感集 | 灵感回归未归档，关联关系保留（？或删除？） |
| 移动正在分析的灵感 | 允许移动，分析继续，但用旧范围的候选 |
| 移动到不存在的灵感集 | 返回404 |
| 灵感集名称重复 | 返回409 |
| 空灵感集 | 允许存在，显示(0) |
| 未归档区域为空 | 允许，显示提示 |
| 跨灵感集的关联建议 | Agent不会建议，数据库约束无需改变 |

## 七、待讨论问题

1. **删除灵感集时的关联处理**：
   - 方案A：保留所有关联（跨灵感集关联可能无意义）
   - 方案B：删除该灵感集内灵感的所有关联

2. **"我的灵感集"勾选是否跨视图保持**：
   - 方案A：切换视图时清空（简单，避免混淆）
   - 方案B：保持勾选，但只能选同一视图内的（复杂）

3. **未归档区域的命名**：
   - "未归档"
   - "收集箱"
   - "临时灵感"

4. **灵感集图标/颜色**：
   - 是否为每个灵感集分配颜色，在节点上显示？

## 八、验收标准

- [ ] 能创建、编辑、删除灵感集
- [ ] 新建灵感时能选择归档目标
- [ ] 能在未归档/各灵感集之间切换视图
- [ ] 未归档灵感只与未归档灵感关联
- [ ] 归档灵感只与同灵感集内灵感关联
- [ ] 能移动灵感到不同灵感集
- [ ] 删除灵感集后，灵感回归未归档
- [ ] 从当前视图选择灵感生成开发方案正常工作
- [ ] 回归测试：现有灵感迁移后全部进入未归档，功能正常
