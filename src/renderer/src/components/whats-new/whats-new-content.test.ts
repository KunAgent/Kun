import { describe, expect, it } from 'vitest'
import { pickHighlights } from '@shared/release-notes-summary'
import { loadWhatsNewContent, releaseNotesLanguage } from './whats-new-content'

const note = (version: string, feature: string): string =>
  `# Kun ${version}\n\n${version} 简介。\n\n## ✨ 新功能\n\n- **${feature}**：说明。\n`

const files = {
  '../release/release-v0.3.8.md': async () => note('0.3.8', '八'),
  '../release/release-v0.3.9.md': async () => note('0.3.9', '九'),
  '../release/release-v0.3.10.md': async () => note('0.3.10', '十'),
  '../release/release-v0.3.11.md': async () => note('0.3.11', '十一')
}

describe('loadWhatsNewContent', () => {
  it('loads the current version and the skipped ones between, newest first', async () => {
    const content = await loadWhatsNewContent(
      { version: '0.3.11', previousVersion: '0.3.8', changelogUrl: 'https://example.com/log' },
      'zh',
      files
    )
    expect(content.current?.features[0]?.title).toBe('十一')
    expect(content.older.map((summary) => summary.version)).toEqual(['0.3.10', '0.3.9'])
    expect(content.previousVersion).toBe('0.3.8')
  })

  it('falls back to the feed notes, then to nothing, when no file is bundled', async () => {
    const fromFeed = await loadWhatsNewContent(
      { version: '0.4.0', releaseNotes: '- **新东西**：说明。', changelogUrl: 'https://example.com/log' },
      'zh',
      files
    )
    expect(fromFeed.current?.features).toEqual([{ title: '新东西', body: '说明。' }])

    const missing = await loadWhatsNewContent({ version: '0.4.1', changelogUrl: 'https://example.com/log' }, 'zh', files)
    expect(missing.current).toBeNull()
    expect(missing.older).toEqual([])
  })

  it('bundles the real release notes', async () => {
    const content = await loadWhatsNewContent({ version: '0.3.11', changelogUrl: '' }, 'en')
    expect(content.current?.features.length).toBeGreaterThan(0)
  })

  it.each(['zh', 'en'] as const)('loads bundled 0.4.3 in %s with skipped release history', async (language) => {
    const changelogUrl = 'https://github.com/KunAgent/Kun/compare/v0.4.2...v0.4.3'
    const content = await loadWhatsNewContent(
      { version: 'v0.4.3', previousVersion: '0.4.1', changelogUrl },
      language
    )
    expect(content.current?.version).toBe('0.4.3')
    expect(content.current?.features[0]?.title).toBe(
      language === 'zh' ? '计划执行 Agent 选择' : 'Choose the plan execution Agent'
    )
    expect(content.current?.fixes).toHaveLength(7)
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.2'])
    expect(content.changelogUrl).toBe(changelogUrl)
  })

  it.each(['zh', 'en'] as const)('loads bundled 0.4.4 in %s with curated update highlights', async (language) => {
    const changelogUrl = 'https://github.com/KunAgent/Kun/compare/v0.4.3...v0.4.4'
    const content = await loadWhatsNewContent(
      { version: 'v0.4.4', previousVersion: '0.4.2', changelogUrl },
      language
    )
    expect(content.current?.version).toBe('0.4.4')
    expect(content.current?.intro).toContain(language === 'zh' ? '0.4.4 让资料' : 'Kun 0.4.4 brings sources')
    expect(content.current?.features).toHaveLength(8)
    expect(content.current?.fixes).toHaveLength(8)
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(language === 'zh'
      ? ['Work 标签页与论文空间', '分区多画板设计', '数据报告与产物预览']
      : ['Work tabs and paper space', 'Sectioned multi-board designs', 'Data reports and artifact previews'])
    expect(highlights?.alsoUpdated).toEqual(language === 'zh'
      ? ['工作台与新版引导', '统一应用连接入口', '个人助理任务工作流（Lab）', '存储管理与清理']
      : ['Workbench and guided tours', 'Unified app connections', 'Personal-assistant task workflows (Lab)', 'Storage management and cleanup'])
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.3'])
    expect(content.previousVersion).toBe('0.4.2')
    expect(content.changelogUrl).toBe(changelogUrl)
  })

  it.each(['zh', 'en'] as const)('loads bundled 0.4.5 in %s without feed notes or a network request', async (language) => {
    const content = await loadWhatsNewContent(
      { version: 'v0.4.5', previousVersion: 'v0.4.4', changelogUrl: 'https://example.com/0.4.5' },
      language
    )
    expect(content.version).toBe('0.4.5')
    expect(content.current?.intro).toContain(language === 'zh' ? '0.4.5 把 Kun' : 'Kun 0.4.5 brings')
    expect(content.current?.features).toHaveLength(8)
    expect(content.current?.fixes).toHaveLength(6)
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(language === 'zh'
      ? ['桌面伙伴', '手机与桌面远控', 'PDF 标签页与论文助手']
      : ['Desktop companions', 'Phone and desktop control', 'PDF tabs and paper assistant'])
    expect(content.current?.features[7]?.title).toBe(language === 'zh' ? 'Design 预览与缩略图' : 'Design previews and thumbnails')
    expect(content.current?.fixes[0]?.title).toBe(language === 'zh' ? '响应中断' : 'Interrupted responses')
    expect(content.older).toEqual([])
    expect(content.previousVersion).toBe('0.4.4')
    expect(content.changelogUrl).toBe('https://example.com/0.4.5')
  })

  it('keeps 0.4.4 in the history when upgrading to 0.4.5 from 0.4.3', async () => {
    const content = await loadWhatsNewContent(
      { version: '0.4.5', previousVersion: '0.4.3', changelogUrl: '' }, 'zh'
    )
    expect(content.current?.version).toBe('0.4.5')
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.4'])
  })

  it.each(['zh', 'en'] as const)('loads bundled 0.4.6 in %s and skips compatibility notes', async (language) => {
    const changelogUrl = 'https://github.com/KunAgent/Kun/compare/v0.4.5...v0.4.6'
    const content = await loadWhatsNewContent(
      { version: 'v0.4.6', previousVersion: 'v0.4.5', changelogUrl },
      language
    )
    expect(content.version).toBe('0.4.6')
    expect(content.current?.intro).toContain(language === 'zh' ? '0.4.6 把实验训练' : 'Kun 0.4.6 connects')
    expect(content.current?.features).toHaveLength(8)
    expect(content.current?.fixes).toHaveLength(6)
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(language === 'zh'
      ? ['Colab 与 Jupyter Notebook', 'LaTeX 论文项目', 'Antigravity ACP 接入与配额看板']
      : ['Colab and Jupyter Notebooks', 'LaTeX paper projects', 'Antigravity ACP and quota insights'])
    expect(content.current?.features[7]?.title).toBe(
      language === 'zh' ? '独立 CLI 候选包与非交互保护' : 'Standalone CLI candidates and noninteractive guards'
    )
    expect(content.current?.fixes[0]?.title).toBe(
      language === 'zh' ? '外部 Agent 审批请求' : 'External Agent approvals'
    )
    expect(content.older).toEqual([])
    expect(content.previousVersion).toBe('0.4.5')
    expect(content.changelogUrl).toBe(changelogUrl)
  })

  it('keeps 0.4.5 in the history when upgrading to 0.4.6 from 0.4.4', async () => {
    const content = await loadWhatsNewContent(
      { version: '0.4.6', previousVersion: '0.4.4', changelogUrl: '' }, 'zh'
    )
    expect(content.current?.version).toBe('0.4.6')
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.5'])
  })

  it.each([
    ['zh', ['桌面待办与清单', '托管模式与话题简报', 'Agent 与推理控制'], '远程桌面连接'],
    ['en', ['Desktop to-do lists', 'Autopilot and Topic Brief', 'Agent and reasoning controls'], 'Remote desktop connections']
  ] as const)('loads bundled 0.4.9 in %s with its highlights and fixes', async (language, titles, firstFix) => {
    const content = await loadWhatsNewContent(
      { version: 'v0.4.9', previousVersion: 'v0.4.7', changelogUrl: '' },
      language
    )
    expect(content.current?.version).toBe('0.4.9')
    expect(content.current?.intro).toContain('0.4.9')
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(titles)
    expect(highlights?.alsoUpdated).toHaveLength(4)
    expect(content.current?.fixes).toHaveLength(4)
    expect(content.current?.fixes[0]?.title).toBe(firstFix)
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.8'])
  })

  it.each([
    ['zh', ['小 Kun 记忆、Code 学习与日常巡视', '输入区模型来源、配额与 Ultra 推理', '本地移动设备与模拟器调试'], '桌面性能与资源占用'],
    ['en', ['Kun memories, Code learning, and routines', 'Composer model sources, quotas, and Ultra reasoning', 'Local mobile simulators and device debugging'], 'Desktop performance and resource usage']
  ] as const)('loads bundled 0.4.10 in %s with highlights, fixes, and skipped compatibility notes', async (language, titles, firstFix) => {
    const changelogUrl = 'https://github.com/KunAgent/Kun/compare/v0.4.9...v0.4.10'
    const content = await loadWhatsNewContent(
      { version: 'v0.4.10', previousVersion: '0.4.8', changelogUrl },
      language
    )
    expect(content.current?.version).toBe('0.4.10')
    expect(content.current?.intro).toContain('0.4.10')
    expect(content.current?.features).toHaveLength(8)
    expect(content.current?.fixes).toHaveLength(6)
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(titles)
    expect(highlights?.alsoUpdated).toHaveLength(4)
    expect(content.current?.fixes[0]?.title).toBe(firstFix)
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.9'])
    expect(content.changelogUrl).toBe(changelogUrl)
  })

  it.each([
    ['zh', ['KunDive 语音屏幕助手', '输入框定时发送与错峰执行', '远控作业中心、无线副屏与文件互传'], 'Codex 降级恢复与模型连接稳定'],
    ['en', ['KunDive voice screen assistant', 'Scheduled sends and off-peak queue', 'Remote Control Center, wireless display, and file transfer'], 'Codex HTTP recovery and model stability']
  ] as const)('loads bundled 0.4.11 in %s with highlights, fixes, and skipped compatibility notes', async (language, titles, firstFix) => {
    const changelogUrl = 'https://github.com/KunAgent/Kun/compare/v0.4.10...v0.4.11'
    const content = await loadWhatsNewContent(
      { version: 'v0.4.11', previousVersion: '0.4.9', changelogUrl },
      language
    )
    expect(content.current?.version).toBe('0.4.11')
    expect(content.current?.intro).toContain('0.4.11')
    expect(content.current?.features).toHaveLength(8)
    expect(content.current?.fixes).toHaveLength(6)
    const highlights = content.current ? pickHighlights(content.current) : null
    expect(highlights?.highlights.map((item) => item.title)).toEqual(titles)
    expect(highlights?.alsoUpdated).toHaveLength(4)
    expect(content.current?.fixes[0]?.title).toBe(firstFix)
    expect(content.older.map((summary) => summary.version)).toEqual(['0.4.10'])
    expect(content.changelogUrl).toBe(changelogUrl)
  })

  it('maps UI locales to the two release-note languages', () => {
    expect(releaseNotesLanguage('zh')).toBe('zh')
    expect(releaseNotesLanguage('zh-CN')).toBe('zh')
    expect(releaseNotesLanguage('ja')).toBe('en')
    expect(releaseNotesLanguage(undefined)).toBe('en')
  })
})
