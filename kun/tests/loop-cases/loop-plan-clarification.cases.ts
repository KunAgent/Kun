import { describe, expect, it } from 'vitest'
import { isPlanClarifyingQuestion } from '../../src/loop/agent-loop.js'

describe('isPlanClarifyingQuestion', () => {
  it('detects prose that asks the user to choose or supply scope', () => {
    expect(isPlanClarifyingQuestion('Do you want an interactive map or a static page?')).toBe(true)
    // Full-width question mark + Chinese choice cues (哪/还是/你想要).
    expect(isPlanClarifyingQuestion('请确认你想要的是哪一种？还是有其他想法？')).toBe(true)
    // Question on the last line of an option list.
    expect(
      isPlanClarifyingQuestion('Options:\n1. Map\n2. Static page\n3. Globe\nWhich one?')
    ).toBe(true)
    // The "?" need not be the final character (caught within the last lines).
    expect(isPlanClarifyingQuestion('Which one do you want? (please pick)')).toBe(true)
    // Mid-line "#" (a hash route) is not a Markdown heading.
    expect(isPlanClarifyingQuestion('Add a #/world route. Which framework?')).toBe(true)
    expect(isPlanClarifyingQuestion('  Which one do you want?  \n')).toBe(true)
  })

  it('does not pause a real plan, even one ending with a confirmation question', () => {
    // Markdown heading → structured plan.
    expect(isPlanClarifyingQuestion('## Plan\nStep 1: build it.\nReady?')).toBe(false)
    // Heading-less numbered plan ending in a generic confirmation (no choice cue).
    expect(
      isPlanClarifyingQuestion('1. Create index.html\n2. Add CSS\n3. Test it.\nSound good?')
    ).toBe(false)
    // Bold-labelled plan ending in a confirmation question.
    expect(
      isPlanClarifyingQuestion(
        '**Summary**\nBuild the page.\n**Steps**\n1. Do X\nDoes this work for you?'
      )
    ).toBe(false)
    // A question mark with no choice cue is a confirmation, not a clarification.
    expect(isPlanClarifyingQuestion('I built the page. OK to proceed?')).toBe(false)
    // No question at all.
    expect(isPlanClarifyingQuestion('I will implement the world page now.')).toBe(false)
    expect(isPlanClarifyingQuestion('')).toBe(false)
    expect(isPlanClarifyingQuestion('   ')).toBe(false)
  })
})
