import { BadGatewayException } from '@nestjs/common';
export const ANALYSIS_VERSION = 'gmail-analysis-v1';
export const CATEGORIES = [
  'UNCLASSIFIED',
  'PRIMARY',
  'WORK',
  'PERSONAL',
  'FINANCE',
  'PROMOTIONS',
  'SOCIAL',
  'SPAM',
  'OTHER',
] as const;
export const PRIORITIES = [
  'UNCLASSIFIED',
  'LOW',
  'MEDIUM',
  'HIGH',
  'URGENT',
] as const;
export interface GmailAnalysis {
  category: (typeof CATEGORIES)[number];
  priority: (typeof PRIORITIES)[number];
  summary: string;
  intent: string;
  requires_action: boolean;
  requires_reply: boolean;
  action_description: string | null;
  deadline_at: string | null;
  confidence: number;
  evidence: string[];
  tasks: { title: string; evidence: string }[];
  appointments: { title: string; starts_at: string | null; evidence: string }[];
}
export interface AnalysisResponse {
  version: string;
  model: string;
  analysis: GmailAnalysis;
  input_tokens: number;
  output_tokens: number;
}
export function parseAnalysisResponse(value: unknown): AnalysisResponse {
  const fail = (): never => {
    throw new BadGatewayException('Invalid Gmail AI response');
  };
  if (!value || typeof value !== 'object') return fail();
  const r = value as AnalysisResponse,
    a = r.analysis;
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.length <= max;
  const nullable = (v: unknown, max: number) => v === null || text(v, max);
  const date = (v: unknown) =>
    v === null ||
    (typeof v === 'string' &&
      /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(v) &&
      Number.isFinite(Date.parse(v)));
  if (
    r.version !== ANALYSIS_VERSION ||
    !text(r.model, 120) ||
    !r.model ||
    !Number.isInteger(r.input_tokens) ||
    r.input_tokens < 0 ||
    !Number.isInteger(r.output_tokens) ||
    r.output_tokens < 0 ||
    !a ||
    !CATEGORIES.includes(a.category) ||
    !PRIORITIES.includes(a.priority) ||
    !text(a.summary, 2000) ||
    !a.summary ||
    !text(a.intent, 120) ||
    typeof a.requires_action !== 'boolean' ||
    typeof a.requires_reply !== 'boolean' ||
    !nullable(a.action_description, 1000) ||
    !date(a.deadline_at) ||
    !Number.isFinite(a.confidence) ||
    a.confidence < 0 ||
    a.confidence > 1 ||
    !Array.isArray(a.evidence) ||
    a.evidence.length > 10 ||
    a.evidence.some((x) => !text(x, 500)) ||
    !Array.isArray(a.tasks) ||
    a.tasks.length > 10 ||
    a.tasks.some((x) => !x || !text(x.title, 300) || !text(x.evidence, 500)) ||
    !Array.isArray(a.appointments) ||
    a.appointments.length > 10 ||
    a.appointments.some(
      (x) =>
        !x ||
        !text(x.title, 300) ||
        !text(x.evidence, 500) ||
        !date(x.starts_at),
    )
  )
    return fail();
  return r;
}
