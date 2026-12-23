import { describe, it, expect, vi, beforeEach } from 'vitest';

const mountMock = vi.fn();
const createAppMock = vi.fn(() => ({ mount: mountMock }));
const isStagingBuildMock = vi.fn(() => false);
const showStagingBannerMock = vi.fn();

vi.mock('vue', () => ({
  createApp: createAppMock,
}));

vi.mock('../src/App.vue', () => ({
  default: { name: 'MockApp' },
}));

vi.mock('../src/style.css', () => ({}));

vi.mock('../src/staging-banner.js', () => ({
  isStagingBuild: isStagingBuildMock,
  showStagingBanner: showStagingBannerMock,
}));

describe('main entry', () => {
  beforeEach(() => {
    vi.resetModules();
    createAppMock.mockClear();
    mountMock.mockClear();
    isStagingBuildMock.mockClear();
    showStagingBannerMock.mockClear();
  });

  it('mounts the app without a staging banner in production', async () => {
    isStagingBuildMock.mockReturnValue(false);
    await import('../src/main.js');
    expect(createAppMock).toHaveBeenCalledTimes(1);
    expect(mountMock).toHaveBeenCalledWith('#app');
    expect(showStagingBannerMock).not.toHaveBeenCalled();
  });

  it('shows the staging banner in staging builds', async () => {
    isStagingBuildMock.mockReturnValue(true);
    await import('../src/main.js');
    expect(mountMock).toHaveBeenCalledWith('#app');
    expect(showStagingBannerMock).toHaveBeenCalledTimes(1);
  });
});
