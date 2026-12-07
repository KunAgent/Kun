import english from '../locales/en/common/sidebar.json'

export type DailyNotesCopy = typeof english.dailyNotes

const translations = import.meta.glob<Partial<DailyNotesCopy>>('../locales/*/common/sidebar.json', {
  eager: true, import: 'dailyNotes'
})
const localizedCopy = Object.fromEntries(Object.entries(translations).map(([path, copy]) => [
  path, { ...english.dailyNotes, ...copy }
]))

export function dailyNotesCopy(locale: string): DailyNotesCopy {
  return localizedCopy[`../locales/${locale}/common/sidebar.json`] ?? english.dailyNotes
}
