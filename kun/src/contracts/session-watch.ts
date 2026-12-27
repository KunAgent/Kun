import { z } from 'zod'

const Id = z.string().trim().min(1).max(180)
const Target = z.enum(['notify', 'design', 'review', 'verify', 'auto', 'inspect'])
export type WatchTarget = z.infer<typeof Target>
export const WatchCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), clientRequestId: Id, until: z.string().datetime({ offset: true }),
    autoAnswer: z.boolean(), autoRevise: z.boolean(),
    selections: z.array(z.object({ threadId: Id, turnId: Id, target: Target, requireReview: z.boolean().optional() }).strict()).min(1).max(12) }).strict(),
  z.object({ action: z.literal('supplement'), id: Id, revision: z.number().int().positive(),
    text: z.string().trim().min(1).max(600) }).strict(),
  z.object({ action: z.literal('adjust'), id: Id, revision: z.number().int().positive(),
    until: z.string().datetime({ offset: true }), target: z.enum(['auto', 'inspect']), requireReview: z.literal(true).optional(),
    criteria: z.array(z.string().trim().min(1).max(1200)).min(1).max(12).optional() }).strict(),
  z.object({ action: z.literal('decide'), id: Id, revision: z.number().int().positive(),
    decision: z.enum(['pause', 'resume', 'stop', 'deliver', 'approve', 'revise', 'answer', 'retry']),
    digest: Id.optional(), feedback: z.string().trim().min(1).max(1600).optional(), inputId: Id.optional(),
    option: z.number().int().nonnegative().optional() }).strict()
])
export type WatchCommand = z.infer<typeof WatchCommandSchema>
export type WatchCandidate = { threadId: string; turnId: string; title: string; workspace: string; requirement: string;
  state: string; observeOnly?: boolean
  observeReason?: 'permissions' | 'workspace' | 'queue' | 'harness' | 'mode' | 'managed' | 'autopilot' | 'workers' | 'unavailable' }
export type WatchDesign = { digest: string; version: number; documentId: string; title: string; approvalBlocked?: string;
  changes?: { from: number; added: string[]; modified: string[]; removed: string[] }
  screens: { contentId?: string; name: string; relativePath: string; width: number; height: number }[] }
export type WatchCriterion = { text: string; status: 'pending' | 'passed' | 'missing' | 'unknown'; evidence?: string }
export type WatchBrief = { goal: string; mode: 'implement' | 'design' | 'review' | 'check'; context: string[]; constraints: string[] }
export type WatchEntry = WatchCandidate & { id: string; revision: number; batchId: string; until: string; started: string;
  target: WatchTarget; autoAnswer: boolean; autoRevise: boolean; rounds: number; revisions: number;
  status: 'running' | 'waiting' | 'review' | 'paused' | 'completed' | 'expired' | 'stopped';
  brief?: WatchBrief; budget?: { rounds: number; revisions: number }; retryAt?: string; requireReview?: boolean
  stage?: 'checking' | 'repairing' | 'rechecking' | 'unverified' | 'accepted' | 'deciding' | 'advancing' | 'recovering'; criteria?: WatchCriterion[];
  permissionPending?: boolean; scopeLocked?: boolean; canEnableReview?: boolean; summary: string; design?: WatchDesign; input?: { id: string; question: string; options: string[]; descriptions?: string[]; suggestion?: number };
  log: { at: string; kind: 'reply' | 'review' | 'continue' | 'user' | 'status'; text: string }[] }
export type WatchDashboard = { entries: WatchEntry[]; candidates: WatchCandidate[] }
