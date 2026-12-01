import { NextResponse } from 'next/server';
import { requireAuth } from '@/lib/api-guard';
import { describeAndAnalyzeFood } from '@/lib/ai-engine';
import { aiRateLimiter, applyRateLimit, getClientKey } from '@/lib/rate-limit';
import { logger, generateRequestId } from '@/lib/logger';

export const maxDuration = 30;

export async function POST(req: Request) {
  const requestId = generateRequestId();
  const clientKey = getClientKey(req);

  const rateLimitResult = applyRateLimit(req, aiRateLimiter, clientKey);
  if (rateLimitResult && !rateLimitResult.success) {
    return NextResponse.json(
      { error: 'Too many AI requests. Please wait a moment.' },
      { status: 429, headers: rateLimitResult.headers }
    );
  }

  try {
    const guard = await requireAuth();
    if (guard.error) return guard.error;

    const body = await req.json().catch(() => ({}));
    const description = String(body.description || '').trim();
    const clarifications = body.clarifications ? String(body.clarifications).trim().slice(0, 500) : undefined;
    if (!description || description.length < 2) {
      return NextResponse.json(
        { error: 'Please describe what you ate (e.g. "1 masala dosa with chutney" or "2 slices veg pizza").' },
        { status: 400, headers: rateLimitResult?.headers || {} }
      );
    }

    const result = await describeAndAnalyzeFood(description.slice(0, 500), guard.db.foods, guard.db.aiConfig, clarifications);
    logger.audit('AI describe food', { length: description.length, mode: result.mode }, guard.session.userId, requestId);

    return NextResponse.json(result, { headers: rateLimitResult?.headers || {} });
  } catch (err) {
    logger.error('AI Describe POST error', { error: err }, undefined, requestId);
    return NextResponse.json(
      { error: 'Unable to analyze food description right now. Please try again.' },
      { status: 500, headers: rateLimitResult?.headers || {} }
    );
  }
}
