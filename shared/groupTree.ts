import type { StreamerGroup } from './types';

export interface GroupTreeNode {
  group: StreamerGroup;
  children: StreamerGroup[];
}

export interface FlattenedGroupItem {
  group: StreamerGroup;
  depth: 0 | 1;
  parentName?: string;
}

/**
 * 构建严格两级分组树（无合法父分组或父级异常时自动按一级分组兜底，保证零丢组）
 */
export function buildGroupTree(groups: StreamerGroup[]): GroupTreeNode[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const hasRawParent = new Set(
    groups.filter((g) => Boolean(g.parentId && g.parentId !== g.id && g.id !== 'default')).map((g) => g.id)
  );

  const resolveValidParentId = (g: StreamerGroup): string | undefined => {
    if (!g.parentId || g.id === 'default' || g.parentId === g.id) return undefined;
    const parent = byId.get(g.parentId);
    if (!parent || hasRawParent.has(parent.id)) return undefined;
    return parent.id;
  };

  const topNodes: GroupTreeNode[] = [];
  const nodeById = new Map<string, GroupTreeNode>();

  for (const g of groups) {
    if (!resolveValidParentId(g)) {
      const node: GroupTreeNode = { group: g, children: [] };
      topNodes.push(node);
      nodeById.set(g.id, node);
    }
  }

  for (const g of groups) {
    const pid = resolveValidParentId(g);
    if (!pid) continue;
    const parentNode = nodeById.get(pid);
    if (parentNode) {
      parentNode.children.push(g);
    } else {
      topNodes.push({ group: g, children: [] });
    }
  }

  return topNodes;
}

/**
 * 将两级分组按层级展平（用于下拉框、右键菜单与树形排序提交）
 */
export function flattenGroupsHierarchical(groups: StreamerGroup[]): FlattenedGroupItem[] {
  const out: FlattenedGroupItem[] = [];
  for (const node of buildGroupTree(groups)) {
    out.push({ group: node.group, depth: 0 });
    for (const child of node.children) {
      out.push({ group: child, depth: 1, parentName: node.group.name });
    }
  }
  return out;
}

/**
 * 获取目标分组及其所有直接子分组的 ID 集合（用于父组一键拉流等联动场景）
 */
export function getGroupSubtreeIds(groups: StreamerGroup[], groupId: string): Set<string> {
  const ids = new Set<string>([groupId]);
  const node = buildGroupTree(groups).find((n) => n.group.id === groupId);
  if (node) {
    for (const child of node.children) {
      ids.add(child.id);
    }
  }
  return ids;
}

/**
 * 格式化分组完整路径名（子分组显示为「父分组 / 子分组」）
 */
export function formatGroupLabel(groups: StreamerGroup[], groupId: string): string {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const target = byId.get(groupId);
  if (!target) return byId.get('default')?.name || '默认分组';
  if (target.parentId && target.id !== 'default') {
    const parent = byId.get(target.parentId);
    if (parent && parent.id !== target.id) {
      return `${parent.name} / ${target.name}`;
    }
  }
  return target.name;
}
