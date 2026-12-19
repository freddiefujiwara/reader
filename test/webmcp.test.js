import { describe, it, expect, vi } from 'vitest';
import { getModelContext, registerWebMcpTools } from '../src/lib/webmcp.js';

function fakeModelContext() {
  const calls = [];
  return {
    calls,
    registerTool(tool, options) {
      calls.push({ tool, options });
    },
  };
}

const tools = [
  { name: 'tool_a', description: 'A', inputSchema: { type: 'object' }, execute: async () => ({}) },
  { name: 'tool_b', description: 'B', inputSchema: { type: 'object' }, execute: async () => ({}) },
];

describe('webmcp helper', () => {
  it('modelContext が無いブラウザでは何もしない', () => {
    expect(getModelContext({ document: {}, navigator: {} })).toBeNull();
    expect(registerWebMcpTools(tools, { scope: { document: {}, navigator: {} } })).toBeNull();
    expect(getModelContext(undefined)).toBeNull();
    expect(getModelContext({ document: { modelContext: {} } })).toBeNull();
  });

  it('document.modelContext を navigator.modelContext より優先する', () => {
    const fromDocument = fakeModelContext();
    const fromNavigator = fakeModelContext();
    const scope = { document: { modelContext: fromDocument }, navigator: { modelContext: fromNavigator } };
    expect(getModelContext(scope)).toBe(fromDocument);
    registerWebMcpTools(tools, { scope });
    expect(fromDocument.calls).toHaveLength(2);
    expect(fromNavigator.calls).toHaveLength(0);
  });

  it('古いブラウザでは navigator.modelContext を使う', () => {
    const fromNavigator = fakeModelContext();
    const scope = { document: {}, navigator: { modelContext: fromNavigator } };
    registerWebMcpTools(tools, { scope });
    expect(fromNavigator.calls.map((c) => c.tool.name)).toEqual(['tool_a', 'tool_b']);
  });

  it('全ツールを同じ signal で登録し、abort で解除できる', () => {
    const mc = fakeModelContext();
    const controller = registerWebMcpTools(tools, { scope: { document: { modelContext: mc } } });
    expect(mc.calls.map((c) => c.tool)).toEqual(tools);
    const signal = mc.calls[0].options.signal;
    expect(mc.calls[1].options.signal).toBe(signal);
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  it('外から渡した signal の abort でも解除される', () => {
    const mc = fakeModelContext();
    const outer = new AbortController();
    registerWebMcpTools(tools, { scope: { document: { modelContext: mc } }, signal: outer.signal });
    const signal = mc.calls[0].options.signal;
    outer.abort();
    expect(signal.aborted).toBe(true);

    const mc2 = fakeModelContext();
    const already = new AbortController();
    already.abort();
    registerWebMcpTools(tools, { scope: { document: { modelContext: mc2 } }, signal: already.signal });
    expect(mc2.calls[0].options.signal.aborted).toBe(true);
  });

  it('1つの登録が失敗しても残りは登録し、警告だけ出す', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const registered = [];
    const mc = {
      registerTool(tool) {
        if (tool.name === 'tool_a') throw new Error('boom');
        registered.push(tool.name);
        return Promise.reject(new Error('later'));
      },
    };
    registerWebMcpTools(tools, { scope: { document: { modelContext: mc } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(registered).toEqual(['tool_b']);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
