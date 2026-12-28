import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createTaskHost } from './task-host.js';
import { resolveWorkspace } from './workspace.js';

it('persists named projects and restricts their files to the authorized directory', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'agent-projects-')));
  const state = join(dir, 'state');
  const root = join(dir, 'workspace');
  await mkdir(state);
  await mkdir(join(root, 'nested'), { recursive: true });
  await writeFile(join(root, 'outside.txt'), 'outside');
  await writeFile(join(root, 'nested', 'inside.txt'), 'inside');
  const workspace = await resolveWorkspace(root);
  const db = join(state, 'host.db');
  let host = await createTaskHost(
    db,
    undefined,
    undefined,
    undefined,
    () => workspace,
  );
  try {
    const create = (folder: string) =>
      host.request(
        'POST',
        '/api/projects',
        'application/json',
        JSON.stringify({ name: 'Sample Project', workspace: root, folder }),
      );
    expect((await create('../state')).status).toBe(422);
    const result = await create('nested');
    expect(result.status).toBe(201);
    const project = JSON.parse(result.body);
    expect(project).toMatchObject({
      name: 'Sample Project',
      workspace: { path: join(root, 'nested') },
    });
    const files = await host.request(
      'GET',
      '/api/projects/' + project.id + '/files',
    );
    expect(
      JSON.parse(files.body).entries.map((file: { path: string }) => file.path),
    ).toEqual(['inside.txt']);
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          done: true,
          message: {
            role: 'assistant',
            content: 'fixture',
            ...(calls++ === 0
              ? {
                  tool_calls: [
                    {
                      function: {
                        name: 'propose_candidate_edits',
                        arguments: {
                          edits: [
                            { path: 'inside.txt', content: 'project change' },
                          ],
                        },
                      },
                    },
                  ],
                }
              : {}),
          },
        }),
      ),
    );
    const task = await host.request(
      'POST',
      '/api/tasks',
      'application/json',
      JSON.stringify({ goal: 'Update inside.txt', projectId: project.id }),
    );
    expect(task.status, task.body).toBe(201);
    const { taskId } = JSON.parse(task.body);
    expect(
      JSON.parse((await host.request('GET', '/api/tasks/' + taskId)).body),
    ).toMatchObject({
      projectId: project.id,
      workspace: project.workspace,
    });
    await host.close();
    host = await createTaskHost(db);
    expect(
      JSON.parse((await host.request('GET', '/api/tasks')).body).tasks,
    ).toEqual([{ taskId, projectId: project.id, goal: 'Update inside.txt' }]);
    const list = await host.request('GET', '/api/projects');
    expect(JSON.parse(list.body).projects).toEqual([project]);
  } finally {
    vi.unstubAllGlobals();
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('updates and deletes a project while preserving tasks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agent-host-projects-crud-'));
  const stateDir = join(dir, 'state');
  const workspaceDir = join(dir, 'repo');
  const subDir = join(workspaceDir, 'sub');
  await mkdir(stateDir, { recursive: true });
  await mkdir(subDir, { recursive: true });
  const resolved = await resolveWorkspace(workspaceDir);
  const host = await createTaskHost(
    join(stateDir, 'host.db'),
    undefined,
    undefined,
    () => false,
    () => resolved,
  );
  try {
    const createdRes = await host.request(
      'POST',
      '/api/projects',
      'application/json',
      JSON.stringify({ name: 'OldName', workspace: resolved.path }),
    );
    expect(createdRes.status).toBe(201);
    const created = JSON.parse(createdRes.body) as {
      id: string;
      name: string;
      workspace: { path: string };
    };

    const renamedRes = await host.request(
      'POST',
      `/api/projects/${created.id}/update`,
      'application/json',
      JSON.stringify({
        name: 'NewName',
        workspace: resolved.path,
        folder: 'sub',
      }),
    );
    expect(renamedRes.status).toBe(200);
    const renamed = JSON.parse(renamedRes.body) as {
      id: string;
      name: string;
      workspace: { path: string };
    };
    expect(renamed.name).toBe('NewName');
    expect(renamed.workspace.path.endsWith('/sub')).toBe(true);

    const deleteRes = await host.request(
      'POST',
      `/api/projects/${created.id}/delete`,
      'application/json',
      '{}',
    );
    expect(deleteRes.status).toBe(200);

    const listRes = await host.request('GET', '/api/projects');
    expect(JSON.parse(listRes.body)).toEqual({ projects: [] });
  } finally {
    await host.close();
    await rm(dir, { recursive: true, force: true });
  }
});
