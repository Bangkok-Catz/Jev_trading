// Talks to Jev. A failed call throws: it is never turned into an answer.
import { AuthenticationError, TypeSafeClient } from '@typesafe-ai/sdk';

export class Jev {
  constructor({ apiKey, baseUrl, model, maxCallsPerDay }, extra = {}) {
    this.enabled = Boolean(apiKey);
    this.model = model;
    this.maxCallsPerDay = maxCallsPerDay;
    this.usage = { day: '', calls: 0, tokens: 0, totalCalls: 0, totalTokens: 0 };
    this.status = { lastError: null, lastOkAt: null, pausedUntil: 0, failures: 0, latencyMs: null, servedBy: null };
    if (this.enabled) {
      this.client = new TypeSafeClient({
        apiKey, defaultModel: model, timeout: 5000, retry: { maxRetries: 1 }, logLevel: 'off',
        ...(baseUrl ? { baseURL: baseUrl } : {}), ...extra,
      });
    }
  }

  /** Why Jev cannot be asked right now, or null when it can. */
  blocked(now, day) {
    if (!this.enabled) return 'No Jev key set';
    if (this.usage.day !== day) Object.assign(this.usage, { day, calls: 0, tokens: 0 });
    if (this.usage.calls >= this.maxCallsPerDay) return `Daily limit of ${this.maxCallsPerDay} requests reached`;
    if (now < this.status.pausedUntil) return this.status.lastError;
    return null;
  }

  /** @returns {Promise<Record<string, number>>} question id -> probability of yes */
  async ask(state, questions, now) {
    this.usage.calls++;
    this.usage.totalCalls++;
    const started = performance.now();
    try {
      const res = await this.client.systemOne({ state, questions });
      const answers = {};
      for (const id of Object.keys(questions)) {
        const p = res.answers?.[id]?.noul;
        if (typeof p !== 'number' || !(p >= 0 && p <= 1)) throw new Error(`Jev gave no usable answer for "${id}"`);
        answers[id] = p;
      }
      const tokens = res.usage?.input_tokens ?? 0;
      this.usage.tokens += tokens;
      this.usage.totalTokens += tokens;
      Object.assign(this.status, {
        lastError: null, lastOkAt: now, failures: 0, pausedUntil: 0,
        latencyMs: Math.round(performance.now() - started), servedBy: res.model ?? this.model,
      });
      return answers;
    } catch (err) {
      const s = this.status;
      s.failures++;
      s.lastError = err instanceof AuthenticationError ? 'Jev rejected the API key' : `Jev request failed: ${err.message}`;
      // Back off after repeated failures so an outage does not burn the daily limit.
      if (err instanceof AuthenticationError || s.failures >= 3) {
        s.pausedUntil = now + Math.min(15, 2 ** Math.min(s.failures, 4)) * 60_000;
      }
      throw err;
    }
  }
}
