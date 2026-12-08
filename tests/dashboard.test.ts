import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { dashboardRoutes } from '../src/api/routes/dashboard.js';
import { env } from '../src/config/env.js';

const original = env.APPROVAL_API_TOKEN;
const originalPolicy = env.COMPANY_POLICY_JSON;
afterEach(() => { env.APPROVAL_API_TOKEN = original; env.COMPANY_POLICY_JSON = originalPolicy; });
describe('agent dashboard', () => {
  it('serves a shell without exposing records and authenticates data reads', async () => {
    env.APPROVAL_API_TOKEN = 'dashboard-test-token';
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const app = Fastify();
    await app.register(dashboardRoutes, { db: { query } as unknown as Pool });
    const shell = await app.inject('/dashboard');
    expect(shell.statusCode).toBe(200);
    expect(shell.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(shell.body).not.toContain('dashboard-test-token');
    expect((await app.inject('/dashboard/data')).statusCode).toBe(401);
    expect(query).not.toHaveBeenCalled();
    const data = await app.inject({ url: '/dashboard/data', headers: { authorization: 'Bearer dashboard-test-token' } });
    expect(data.statusCode).toBe(200);
    expect(data.json()).toMatchObject({ runs: [], tasks: [], activity: [], totals: [], usage: [] });
    expect(data.headers['cache-control']).toBe('no-store');
    await app.close();
  });
  it('returns an explicit unavailable response instead of fabricated activity', async () => {
    env.APPROVAL_API_TOKEN = 'dashboard-test-token';
    const query = vi.fn().mockRejectedValue(new Error('database unavailable'));
    const app = Fastify();
    await app.register(dashboardRoutes, { db: { query } as unknown as Pool });
    const result = await app.inject({ url: '/dashboard/data', headers: { authorization: 'Bearer dashboard-test-token' } });
    expect(result.statusCode).toBe(503);
    expect(result.json().error).toBe('dashboard_unavailable');
    await app.close();
  });
  it('shares the approved countries so the start form cannot offer an unapproved one', async () => {
    env.APPROVAL_API_TOKEN = 'dashboard-test-token';
    env.COMPANY_POLICY_JSON = JSON.stringify({ approved: true, countries: ['AE', 'SA'], minimumScore: 2,
      services: [{ id: 'journal-selection', description: 'Journal selection and publication assistance' }], signature: 'Macwill Publishers' });
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const app = Fastify();
    await app.register(dashboardRoutes, { db: { query } as unknown as Pool });
    const data = await app.inject({ url: '/dashboard/data', headers: { authorization: 'Bearer dashboard-test-token' } });
    expect(data.statusCode).toBe(200);
    expect(data.json().policy).toMatchObject({ approved: true, countries: ['AE', 'SA'], minimumScore: 2, services: 1 });
    await app.close();
  });
  it('still reports live activity when the policy is missing or unusable', async () => {
    env.APPROVAL_API_TOKEN = 'dashboard-test-token';
    env.COMPANY_POLICY_JSON = '{"approved":false,"countries":[],"minimumScore":3,"services":[],"signature":"x"}';
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const app = Fastify();
    await app.register(dashboardRoutes, { db: { query } as unknown as Pool });
    const data = await app.inject({ url: '/dashboard/data', headers: { authorization: 'Bearer dashboard-test-token' } });
    expect(data.statusCode).toBe(200);
    expect(data.json().policy).toBeNull();
    expect(data.json().runs).toEqual([]);
    await app.close();
  });
});
