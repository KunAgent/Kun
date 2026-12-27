const en = {
  checks: 'Preflight', preview: 'GitHub preview', files: 'Markdown files', unsaved: 'Unsaved',
  errors: 'Errors', warnings: 'Warnings', more: 'Show more', open: 'Open source',
  clean: 'No issues found', empty: 'No Markdown files to check', select: 'Open a Markdown file to preview it.',
  blank: 'This document is empty.', offline: 'Offline · Remote images and raw HTML are hidden.',
  unavailable: 'Image not displayed', parse: 'Could not parse Markdown', conflict: 'Merge conflict',
  local: 'Local path or address', asset: 'Missing image', link: 'Missing link target', anchor: 'Missing anchor',
  frontmatter: 'Invalid YAML front matter', sensitive: 'Possible secret', untracked: 'Target not tracked by Git',
  ignored: 'Ignored target', wiki: 'Wiki link or embed', unsupported: 'Unsupported syntax or URL',
  draft: 'Draft marker', todo: 'Unfinished task'
}
export type PublishCopy = typeof en

const zh: PublishCopy = {
  checks: '发布检查', preview: 'GitHub 预览', files: 'Markdown 文件', unsaved: '未保存',
  errors: '错误', warnings: '警告', more: '显示更多', open: '打开源文件',
  clean: '未发现问题', empty: '没有可检查的 Markdown 文件', select: '打开 Markdown 文件以预览。',
  blank: '文档为空。', offline: '离线预览 · 已隐藏远程图片和原始 HTML。',
  unavailable: '图片未显示', parse: '无法解析 Markdown', conflict: '合并冲突',
  local: '本地路径或地址', asset: '图片缺失', link: '链接目标缺失', anchor: '锚点缺失',
  frontmatter: 'YAML 元数据格式错误', sensitive: '疑似密钥', untracked: '引用目标尚未加入 Git',
  ignored: '目标被忽略', wiki: 'Wiki 链接或嵌入', unsupported: '不支持的语法或网址',
  draft: '草稿标记', todo: '未完成事项'
}
const ja: PublishCopy = {
  checks: '公開前チェック', preview: 'GitHub プレビュー', files: 'Markdown ファイル', unsaved: '未保存',
  errors: 'エラー', warnings: '警告', more: 'さらに表示', open: 'ソースを開く',
  clean: '問題は見つかりませんでした', empty: '対象の Markdown ファイルがありません', select: 'Markdown ファイルを開くとプレビューが表示されます。',
  blank: '空の文書です。', offline: 'オフライン · 外部画像と生の HTML は非表示です。',
  unavailable: '画像を表示できません', parse: 'Markdown の解析に失敗', conflict: 'マージの競合',
  local: 'ローカルパスまたはアドレス', asset: '画像がありません', link: 'リンク先がありません', anchor: 'アンカーがありません',
  frontmatter: 'YAML の構文エラー', sensitive: '機密情報の可能性', untracked: 'Git 未追跡のリンク先',
  ignored: '無視されたリンク先', wiki: 'Wiki リンクまたは埋め込み', unsupported: '非対応の構文または URL',
  draft: '下書きマーカー', todo: '未完了のタスク'
}
const ko: PublishCopy = {
  checks: '게시 전 검사', preview: 'GitHub 미리보기', files: 'Markdown 파일', unsaved: '저장 안 됨',
  errors: '오류', warnings: '경고', more: '더 보기', open: '원본 열기',
  clean: '발견된 문제 없음', empty: '검사할 Markdown 파일 없음', select: '미리 볼 Markdown 파일을 여세요.',
  blank: '빈 문서입니다.', offline: '오프라인 · 원격 이미지와 원시 HTML은 숨겨집니다.',
  unavailable: '이미지 표시 안 됨', parse: 'Markdown 분석 실패', conflict: '병합 충돌',
  local: '로컬 경로 또는 주소', asset: '이미지 없음', link: '링크 대상 없음', anchor: '앵커 없음',
  frontmatter: '잘못된 YAML 구문', sensitive: '기밀 정보 가능성', untracked: 'Git에서 추적되지 않은 대상',
  ignored: '무시된 대상', wiki: '위키 링크 또는 임베드', unsupported: '지원되지 않는 구문 또는 URL',
  draft: '초안 표시', todo: '미완료 작업'
}
const ru: PublishCopy = {
  checks: 'Проверка', preview: 'Просмотр GitHub', files: 'Файлы Markdown', unsaved: 'Не сохранено',
  errors: 'Ошибки', warnings: 'Предупреждения', more: 'Показать ещё', open: 'Открыть исходник',
  clean: 'Проблем не найдено', empty: 'Нет файлов Markdown для проверки', select: 'Откройте файл Markdown для просмотра.',
  blank: 'Пустой документ.', offline: 'Офлайн · Внешние изображения и HTML скрыты.',
  unavailable: 'Изображение скрыто', parse: 'Ошибка разбора Markdown', conflict: 'Конфликт слияния',
  local: 'Локальный путь или адрес', asset: 'Нет изображения', link: 'Битая ссылка', anchor: 'Якорь не найден',
  frontmatter: 'Ошибка YAML', sensitive: 'Возможный секрет', untracked: 'Цель не отслеживается Git',
  ignored: 'Игнорируемый путь', wiki: 'Вики-ссылка или вставка', unsupported: 'Неподдерживаемый синтаксис или URL',
  draft: 'Метка черновика', todo: 'Незавершённая задача'
}

export function publishCopy(language: string = 'en'): PublishCopy {
  switch (language.toLowerCase().split(/[-_]/)[0]) {
    case 'zh': return zh
    case 'ja': return ja
    case 'ko': return ko
    case 'ru': return ru
    default: return en
  }
}
