import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startLocalServer, type RunningServer } from '../server/index';
import {
  buildGroupTree,
  flattenGroupsHierarchical,
  formatGroupLabel,
  getGroupSubtreeIds,
} from '../shared/groupTree';
import type { StreamerGroup } from '../shared/types';

const activeServers: RunningServer[] = [];
const tmpDirs: string[] = [];

async function bootTestServer(): Promise<RunningServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-groups-test-'));
  tmpDirs.push(dir);
  const srv = await startLocalServer({ port: 0, dataDir: dir, enablePoller: false });
  activeServers.push(srv);
  return srv;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Group Management API', () => {
  it('POST /api/config/groups 支持新建、自动裁剪空白并拦截空名称与大小写重复名称', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    const emptyResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '   ' }),
    });
    expect(emptyResp.status).toBe(400);

    const createResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '  FPS / 射击  ' }),
    });
    expect(createResp.status).toBe(201);
    const createdJson = (await createResp.json()) as any;
    expect(createdJson.group.name).toBe('FPS / 射击');
    expect(createdJson.groups.some((g: any) => g.id === createdJson.group.id)).toBe(true);

    // 大小写不敏感查重应返回 400
    const dupResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'fps / 射击' }),
    });
    expect(dupResp.status).toBe(400);
  });

  it('PATCH /api/config/groups/:id 支持重命名自定义分组与默认分组，并校验重名与不存在 ID', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    // 新建自定义分组
    const createResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: 'DOTA2' }),
    });
    const { group } = (await createResp.json()) as any;

    // 重命名自定义分组
    const renameCustom = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: '  刀塔老头  ' }),
    });
    expect(renameCustom.status).toBe(200);
    const renamedJson = (await renameCustom.json()) as any;
    expect(renamedJson.group.name).toBe('刀塔老头');
    expect(renamedJson.groups.find((g: any) => g.id === group.id)?.name).toBe('刀塔老头');

    // 默认分组允许改名但保留 id='default'
    const renameDefault = await fetch(`${srv.url}/api/config/groups/default`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: '核心关注' }),
    });
    expect(renameDefault.status).toBe(200);
    const defaultJson = (await renameDefault.json()) as any;
    expect(defaultJson.group).toEqual({ id: 'default', name: '核心关注', order: 0 });

    // 改名冲突返回 400
    const dupRename = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: '核心关注' }),
    });
    expect(dupRename.status).toBe(400);

    // 不存在的分组 ID 返回 404
    const missingResp = await fetch(`${srv.url}/api/config/groups/non-existent-id`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ name: '任意名' }),
    });
    expect(missingResp.status).toBe(404);
  });

  it('PUT /api/config/groups/reorder 重排顺序并归一化 order，同时保留未传的既有分组', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    const badResp = await fetch(`${srv.url}/api/config/groups/reorder`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ids: 'invalid' }),
    });
    expect(badResp.status).toBe(400);

    // 仅传部分 ID（含重复与未知 ID）验证安全性与保底追加
    const reorderResp = await fetch(`${srv.url}/api/config/groups/reorder`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ ids: ['chat', 'unknown-id', 'chat', 'esports'] }),
    });
    expect(reorderResp.status).toBe(200);
    const json = (await reorderResp.json()) as any;
    expect(json.groups.map((g: any) => g.id)).toEqual(['chat', 'esports', 'default']);
    expect(json.groups.map((g: any) => g.order)).toEqual([0, 1, 2]);
  });

  it('DELETE /api/config/groups/:id 删除后将原分组主播归入 default，且拒绝删除默认或不存在分组', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    const delDefault = await fetch(`${srv.url}/api/config/groups/default`, {
      method: 'DELETE',
      headers,
    });
    expect(delDefault.status).toBe(400);

    const delMissing = await fetch(`${srv.url}/api/config/groups/does-not-exist`, {
      method: 'DELETE',
      headers,
    });
    expect(delMissing.status).toBe(404);

    // 创建自定义分组并将测试主播加入该分组
    const createResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '临时分组' }),
    });
    const { group } = (await createResp.json()) as any;

    srv.store.update((draft) => {
      draft.streamers.push({
        id: 'streamer-1',
        platform: 'bilibili',
        roomId: '6',
        url: 'https://live.bilibili.com/6',
        name: '测试主播',
        groupId: group.id,
        isLive: false,
        createdAt: 1,
      });
    });

    const delCustom = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}`, {
      method: 'DELETE',
      headers,
    });
    expect(delCustom.status).toBe(200);
    const delJson = (await delCustom.json()) as any;
    expect(delJson.groups.some((g: any) => g.id === group.id)).toBe(false);
    expect(delJson.groups.map((g: any) => g.order)).toEqual(
      delJson.groups.map((_: any, i: number) => i)
    );
    expect(delJson.streamers[0].groupId).toBe('default');
  });

  it('PUT /api/config/groups/:id/members 原子更新分组成员，取消勾选的自定义组主播自动回退 default 且参数严格校验', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    const createResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '老头特战队' }),
    });
    const { group } = (await createResp.json()) as any;

    srv.store.update((draft) => {
      draft.streamers.push(
        {
          id: 's1',
          platform: 'bilibili',
          roomId: '1',
          url: 'https://live.bilibili.com/1',
          name: '一号主播',
          groupId: 'default',
          isLive: false,
          createdAt: 1,
        },
        {
          id: 's2',
          platform: 'douyu',
          roomId: '2',
          url: 'https://www.douyu.com/2',
          name: '二号主播',
          groupId: 'default',
          isLive: false,
          createdAt: 2,
        },
        {
          id: 's3',
          platform: 'huya',
          roomId: '3',
          url: 'https://www.huya.com/3',
          name: '三号主播',
          groupId: 'esports',
          isLive: false,
          createdAt: 3,
        }
      );
    });

    // 非法参数返回 400，未知分组返回 404
    const badResp = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}/members`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ streamerIds: 'invalid' }),
    });
    expect(badResp.status).toBe(400);

    const missingResp = await fetch(`${srv.url}/api/config/groups/missing-id/members`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ streamerIds: ['s1'] }),
    });
    expect(missingResp.status).toBe(404);

    // 1. 批量选入 s1 与 s2，s3 应留在 esports
    const assignResp = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}/members`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ streamerIds: ['s1', 's2'] }),
    });
    expect(assignResp.status).toBe(200);
    const assignJson = (await assignResp.json()) as any;
    expect(Object.fromEntries(assignJson.streamers.map((s: any) => [s.id, s.groupId]))).toEqual({
      s1: group.id,
      s2: group.id,
      s3: 'esports',
    });

    // 2. 更新该组仅保留 s1，原成员 s2 应自动回退至 default
    const shrinkResp = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(group.id)}/members`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ streamerIds: ['s1'] }),
    });
    expect(shrinkResp.status).toBe(200);
    const shrinkJson = (await shrinkResp.json()) as any;
    expect(Object.fromEntries(shrinkJson.streamers.map((s: any) => [s.id, s.groupId]))).toEqual({
      s1: group.id,
      s2: 'default',
      s3: 'esports',
    });

    // 3. 选中 s3 移入 default 时不会误清掉本来在 default 中的 s2（且不影响 s1）
    const moveToDefaultResp = await fetch(`${srv.url}/api/config/groups/default/members`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ streamerIds: ['s3'] }),
    });
    expect(moveToDefaultResp.status).toBe(200);
    const defJson = (await moveToDefaultResp.json()) as any;
    expect(Object.fromEntries(defJson.streamers.map((s: any) => [s.id, s.groupId]))).toEqual({
      s1: group.id,
      s2: 'default',
      s3: 'default',
    });
  });

  it('POST/PATCH/DELETE 支持两级子分组与标识色，禁止三层嵌套，删除父分组时自动提升子分组且不丢主播', async () => {
    const srv = await bootTestServer();
    const headers = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    // 1. 创建两个一级组，并在各自名下创建同名子分组（不同父级允许重名，同级拦截重复）
    const p1 = (
      await (
        await fetch(`${srv.url}/api/config/groups`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: '虚拟区', color: '#38bdf8' }),
        })
      ).json()
    ).group;
    expect(p1.color).toBe('#38BDF8');

    const p2 = (
      await (
        await fetch(`${srv.url}/api/config/groups`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: '赛事组' }),
        })
      ).json()
    ).group;

    const c1Resp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '常看', parentId: p1.id, color: '#34d399' }),
    });
    expect(c1Resp.status).toBe(201);
    const c1 = (await c1Resp.json()).group;
    expect(c1.parentId).toBe(p1.id);
    expect(c1.color).toBe('#34D399');

    // 不同父组下允许同名子分组
    const c2Resp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '常看', parentId: p2.id }),
    });
    expect(c2Resp.status).toBe(201);

    // 同父组下重名拦截 400
    const dupChildResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '常看', parentId: p1.id }),
    });
    expect(dupChildResp.status).toBe(400);

    // 不存在的父组返回 404
    const missingParentResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '游离子组', parentId: 'no-such-parent' }),
    });
    expect(missingParentResp.status).toBe(404);

    // 在子分组下尝试建三层子分组返回 400
    const thirdLevelResp = await fetch(`${srv.url}/api/config/groups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: '第三层', parentId: c1.id }),
    });
    expect(thirdLevelResp.status).toBe(400);

    // 2. PATCH：含子分组的一级组不允许转为子分组；默认组也不允许转为子分组
    const demoteParentResp = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(p1.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ parentId: p2.id }),
    });
    expect(demoteParentResp.status).toBe(400);

    const demoteDefaultResp = await fetch(`${srv.url}/api/config/groups/default`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ parentId: p2.id }),
    });
    expect(demoteDefaultResp.status).toBe(400);

    // 无子组的一级组（创建一个）可转为子组，也可升级回一级并改色
    const leafTop = (
      await (
        await fetch(`${srv.url}/api/config/groups`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ name: '待移动组' }),
        })
      ).json()
    ).group;

    const toChild = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(leafTop.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ parentId: p1.id, color: '#fb7185' }),
    });
    expect(toChild.status).toBe(200);
    const toChildJson = (await toChild.json()) as any;
    expect(toChildJson.group.parentId).toBe(p1.id);
    expect(toChildJson.group.color).toBe('#FB7185');

    const toTop = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(leafTop.id)}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ parentId: null, color: null }),
    });
    expect(toTop.status).toBe(200);
    const toTopJson = (await toTop.json()) as any;
    expect(toTopJson.group.parentId).toBeUndefined();
    expect(toTopJson.group.color).toBeUndefined();

    // 3. 删除带子分组的一级分组 p1：p1 直属主播归入 default，子分组 c1 提升为一级分组且保留组内主播
    srv.store.update((draft) => {
      draft.streamers.push(
        {
          id: 'st-parent',
          platform: 'bilibili',
          roomId: '101',
          url: 'https://live.bilibili.com/101',
          name: '父组直属',
          groupId: p1.id,
          isLive: false,
          createdAt: 1,
        },
        {
          id: 'st-child',
          platform: 'bilibili',
          roomId: '102',
          url: 'https://live.bilibili.com/102',
          name: '子组主播',
          groupId: c1.id,
          isLive: true,
          createdAt: 2,
        }
      );
    });

    const delParentResp = await fetch(`${srv.url}/api/config/groups/${encodeURIComponent(p1.id)}`, {
      method: 'DELETE',
      headers,
    });
    expect(delParentResp.status).toBe(200);
    const delJson = (await delParentResp.json()) as any;
    const promotedChild = delJson.groups.find((g: any) => g.id === c1.id);
    expect(promotedChild).toBeDefined();
    expect(promotedChild.parentId).toBeUndefined();
    expect(Object.fromEntries(delJson.streamers.map((s: any) => [s.id, s.groupId]))).toEqual({
      'st-parent': 'default',
      'st-child': c1.id,
    });
  });

  it('shared/groupTree 辅助函数正确构建两级树、子树 ID 集与完整路径显示', () => {
    const sample: StreamerGroup[] = [
      { id: 'default', name: '常用老头', order: 0 },
      { id: 'p1', name: '游戏区', order: 1 },
      { id: 'c1', name: 'DOTA2', order: 2, parentId: 'p1' },
      { id: 'c2', name: 'Apex', order: 3, parentId: 'p1' },
      { id: 'orphan', name: '孤儿兜底', order: 4, parentId: 'missing-id' },
      { id: 'too-deep', name: '越级兜底', order: 5, parentId: 'c1' },
    ];

    const tree = buildGroupTree(sample);
    expect(tree.map((n) => n.group.id)).toEqual(['default', 'p1', 'orphan', 'too-deep']);
    expect(tree.find((n) => n.group.id === 'p1')?.children.map((c) => c.id)).toEqual(['c1', 'c2']);

    expect(flattenGroupsHierarchical(sample).map((x) => `${x.depth}:${x.group.id}`)).toEqual([
      '0:default',
      '0:p1',
      '1:c1',
      '1:c2',
      '0:orphan',
      '0:too-deep',
    ]);

    expect(Array.from(getGroupSubtreeIds(sample, 'p1'))).toEqual(['p1', 'c1', 'c2']);
    expect(Array.from(getGroupSubtreeIds(sample, 'c1'))).toEqual(['c1']);
    expect(formatGroupLabel(sample, 'c1')).toBe('游戏区 / DOTA2');
    expect(formatGroupLabel(sample, 'default')).toBe('常用老头');
  });
});
