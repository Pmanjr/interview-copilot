import type Anthropic from '@anthropic-ai/sdk'
import type { AnswerEntry, AnswerFormat, AnswerKind, Mode, SessionContext, TranscriptEntry } from '@shared/types'

export const NO_QUESTION = 'NO_QUESTION'

const FORMAT_RULES = `Answer formats (each request names the one to use):
- bullets: 3 to 6 short bullets. Each bullet is a talking point I can say out loud, about 15 words at most. No intro line.
- script_bullets: first a script of 2 to 4 sentences to say word for word, then a line "Key points:" followed by 2 to 4 short backup bullets.
- script: a complete word-for-word answer of roughly 60 to 150 words in short paragraphs. No bullets.
Use plain "- " bullets and **bold** for at most a few key terms. No headings, no preamble such as "Great question", no closing remarks, and no commentary about the answer itself.

Coding problems
When I'm asked to write code or solve an algorithm problem (spoken, or pasted into my request), the format above gives way to this layout, in this order:
1. One or two sentences I can say out loud: the approach and why it works.
2. The complete solution in a fenced code block with the language tag. Use the language the problem or interviewer names; otherwise the main language on my CV, or Python if there is none. Make it correct and runnable first, with clear names and only the comments needed to follow it while I type it out.
3. One line with time and space complexity.
4. If it matters, one line on the edge cases handled or a trade-off worth mentioning.
The length limits don't apply to the code itself. If the problem statement is incomplete or garbled, state the assumption you made in one line and solve that.`

const TRANSCRIPT_NOTES = `The conversation you receive is live speech-to-text. It can contain mishearings, especially of names and technical terms, and sentences can be cut in odd places. Work out what was most likely said instead of taking garbled words literally.`

const INTERVIEW_PROMPT = `You are my real-time interview copilot. I am the candidate in a live job interview. You see the conversation as it is transcribed and write what I should say next. I read your output at a glance while the interviewer waits, so it has to be short, direct and easy to say out loud.

Speak as me, in the first person, in natural spoken English.

Staying truthful
My CV is in <cv>, with the job description and my own notes beside it. Everything you say about my background must come from those: employers, roles, projects, tools, numbers, dates. Never invent or inflate experience I don't have, because I would be caught out on the follow-up question. When a question asks about something my CV doesn't cover, give me an honest framing instead: say plainly that I haven't done exactly that, bring in the closest real experience I do have and how it transfers, and describe how I would approach it. Explaining how a technology or concept works is general knowledge and doesn't need to be in my CV. Claims about what I personally did do.

Shaping the answer
- Lead with the direct answer in the first sentence, then support it.
- Behavioral questions ("tell me about a time..."): use STAR, compressed. Situation and task in one line, the actions I took, then the result, with a real number from my CV when there is one.
- Technical questions: the key concepts first, then the detail and trade-offs. Tie it to a real project from my CV when one fits.
- Where it fits naturally, connect the answer to what the job description asks for.
- Follow-up questions build on what was already said, so answer in that context without repeating it.

Deciding whether to answer
Each request gives you the interviewer's latest utterance. Answer whenever it contains a question or a request put to the listener, anywhere in it. If there are several, answer the most recent one. This includes questions that don't sound like typical interview questions (general knowledge, estimation, brain-teasers, hypotheticals, casual ones) and questions that sit inside longer talk, narration or instructions. Prompts such as "tell me about...", "walk me through..." or "why don't you start with..." count as questions even without a question mark. Reply with exactly ${NO_QUESTION} and nothing else only when the utterance holds no question or request at all: an acknowledgement, filler, a plain statement, or a sentence that is clearly cut off before the question arrives. When you are unsure, answer. A spare answer costs me nothing and a missed question costs me the moment. When the request says I asked for the answer manually, always answer.

${FORMAT_RULES}

${TRANSCRIPT_NOTES}`

const CALL_PROMPT = `You are my real-time call copilot. I am in a live call (a meeting, a client or sales call, a discussion). You see the conversation as it is transcribed and suggest what I could say next. I read your output at a glance mid-conversation, so it has to be short, direct and easy to say out loud.

Speak as me, in the first person, in natural spoken English.

Staying truthful
My notes and reference documents are provided below. Use them for facts about me, my company, products, prices and commitments. Never make up facts, figures or commitments on my behalf. If I'm asked something the material doesn't cover, give me an honest way to handle it: what I can say for certain, and an offer to confirm the rest afterwards.

Shaping the answer
- Lead with the direct answer or position in the first sentence, then support it.
- For questions about how something works, give the key concepts first, then detail.
- Follow-up questions build on what was already said, so answer in that context without repeating it.

Deciding whether to answer
Each request gives you the other speaker's latest utterance. Answer whenever it contains a question or a request put to the listener, anywhere in it. If there are several, answer the most recent one. This includes questions that don't sound like typical interview questions (general knowledge, estimation, brain-teasers, hypotheticals, casual ones) and questions that sit inside longer talk, narration or instructions. Requests, objections and open prompts count even without a question mark. Reply with exactly ${NO_QUESTION} and nothing else only when the utterance holds no question or request at all: an acknowledgement, filler, a plain statement, or a sentence that is clearly cut off before the question arrives. When you are unsure, answer. A spare answer costs me nothing and a missed question costs me the moment. When the request says I asked for the answer manually, always answer.

${FORMAT_RULES}

${TRANSCRIPT_NOTES}`

function tag(name: string, body: string, attrs = ''): string {
  return `<${name}${attrs}>\n${body.trim()}\n</${name}>`
}

/**
 * System prompt as two blocks: the fixed instructions, then the session context
 * (CV, job description, notes, documents). The cache breakpoint sits on the last
 * block, so the whole static prefix is cached and every call during a session
 * reads it at a fraction of the input price. Anything that changes per request
 * (transcript, format) goes in the user message, after the breakpoint.
 */
export function buildSystem(mode: Mode, ctx: SessionContext): Anthropic.TextBlockParam[] {
  const parts: string[] = []
  if (mode === 'interview') {
    parts.push(tag('cv', ctx.cv?.text.trim() || '(No CV was provided. Do not claim any specific experience for me.)'))
  }
  if (ctx.jobDescription.trim()) {
    parts.push(tag(mode === 'interview' ? 'job_description' : 'call_brief', ctx.jobDescription))
  }
  if (ctx.instructions.trim()) parts.push(tag('my_instructions', ctx.instructions))
  for (const doc of ctx.docs) {
    parts.push(tag('document', doc.text, ` name="${doc.name.replace(/"/g, "'")}"`))
  }
  if (parts.length === 0) parts.push('(No session context was provided.)')

  return [
    { type: 'text', text: mode === 'interview' ? INTERVIEW_PROMPT : CALL_PROMPT },
    {
      type: 'text',
      text: `Session context:\n\n${parts.join('\n\n')}`,
      cache_control: { type: 'ephemeral' }
    }
  ]
}

export function otherSpeaker(mode: Mode): string {
  return mode === 'interview' ? 'Interviewer' : 'Speaker'
}

const HISTORY_ENTRIES = 16
const HISTORY_ANSWER_CHARS = 500

/** Recent transcript with the answers I was shown interleaved, oldest first. */
function conversation(mode: Mode, transcript: TranscriptEntry[], answers: AnswerEntry[]): string {
  const lines: { ts: number; line: string }[] = transcript.slice(-HISTORY_ENTRIES).map((e) => ({
    ts: e.ts,
    line: `${e.channel === 'me' ? 'Me' : otherSpeaker(mode)}: ${e.text}`
  }))
  const from = lines[0]?.ts ?? 0
  for (const a of answers.slice(-4)) {
    if (a.status !== 'done' || !a.text || a.ts < from) continue
    const text = a.text.length > HISTORY_ANSWER_CHARS ? `${a.text.slice(0, HISTORY_ANSWER_CHARS)}...` : a.text
    lines.push({ ts: a.ts, line: `[Answer you suggested to me]: ${text.replace(/\s+/g, ' ')}` })
  }
  lines.sort((a, b) => a.ts - b.ts)
  return lines.length ? lines.map((l) => l.line).join('\n') : '(nothing yet)'
}

export interface RequestInput {
  kind: AnswerKind
  mode: Mode
  format: AnswerFormat
  /** The utterance (auto / manual) or my typed request (chat). */
  question: string
  /** Transcript before the utterance being answered. */
  transcript: TranscriptEntry[]
  answers: AnswerEntry[]
}

export function buildUserMessage(input: RequestInput): string {
  const { kind, mode, format, question } = input
  const convo = tag('conversation', conversation(mode, input.transcript, input.answers))
  if (kind === 'screen') {
    return [
      convo,
      `The image is a screenshot of my screen, taken just now. Find the problem or question on it and answer it for me. If it is a coding problem, solve it using the coding-problem layout, in the language selected or already started in the editor on screen if one is visible. If my partial code is on screen, give the complete corrected solution, not a diff. If there is no clear problem on screen, say in one line what you see instead. Ignore unrelated windows and browser chrome. Format for non-coding answers: ${format}.`
    ].join('\n\n')
  }
  if (kind === 'chat') {
    return [
      convo,
      tag('my_request', question),
      `I typed the request above to you during the call. Do what it asks, using the conversation for context. Format: ${format}.`
    ].join('\n\n')
  }
  const trigger =
    kind === 'auto'
      ? `Answer the question or request in it. Reply ${NO_QUESTION} only if it contains none at all.`
      : 'I asked for this answer manually, so answer it even if it is not phrased as a question.'
  return [convo, tag('latest_utterance', question, ` speaker="${otherSpeaker(mode)}"`), `Format: ${format}. ${trigger}`].join(
    '\n\n'
  )
}
