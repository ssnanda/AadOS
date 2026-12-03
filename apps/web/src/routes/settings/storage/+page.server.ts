import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { database, hasDatabase, updateState, readState } from '$lib/server/aados-store';
import { storageStatus } from '$lib/server/documents/service';
import { createStorage, listBucketNames, storageConfigFromEnv, storageError } from '$lib/server/documents/storage';
import { env } from '$env/dynamic/private';
import { s3Env, s3EnvLocked } from '$lib/server/integrations';

export const load: PageServerLoad = async () => {
  const state = await readState();
  let usage: { files: number; bytes: number } | null = null;
  if (hasDatabase()) {
    const r = (await (await database()).query('SELECT count(*) AS n, coalesce(sum(size),0) AS b FROM documents').catch(() => ({ rows: [] as any[] }))).rows[0];
    if (r) usage = { files: Number(r.n), bytes: Number(r.b) };
  }
  const s = state.integrations.s3, merged = s3Env(state);
  // Keys are never sent to the page: only whether they are saved and whether the environment fixes a field.
  return {
    status: await storageStatus(), usage, lastOk: state.storageOk || '', locked: s3EnvLocked(),
    form: { endpoint: merged.AADOS_S3_ENDPOINT || '', consoleUrl: s.consoleUrl || '', bucket: merged.AADOS_S3_BUCKET || '', region: merged.AADOS_S3_REGION || '', prefix: s.prefix, forcePathStyle: merged.AADOS_S3_FORCE_PATH_STYLE !== 'false', hasAccessKey: Boolean(merged.AADOS_S3_ACCESS_KEY), hasSecretKey: Boolean(merged.AADOS_S3_SECRET_KEY) }
  };
};

/** What the form currently says, merged like the adapter does: an environment value wins (its input is disabled, so not
 *  submitted), then the typed value, then the saved one (blank key fields keep the saved keys). */
async function typed(f: FormData) {
  const text = (k: string, max = 300) => String(f.get(k) ?? '').trim().slice(0, max);
  const st = await readState(), saved = st.integrations.s3, merged = s3Env(st), lock = s3EnvLocked();
  const pick = (field: keyof typeof lock, envName: string, value: string) => (lock[field] ? merged[envName] || '' : value);
  return {
    saved,
    env: {
      AADOS_S3_ENDPOINT: pick('endpoint', 'AADOS_S3_ENDPOINT', text('endpoint').replace(/\/+$/, '')),
      AADOS_S3_BUCKET: pick('bucket', 'AADOS_S3_BUCKET', text('bucket', 63)),
      AADOS_S3_REGION: pick('region', 'AADOS_S3_REGION', text('region', 40)),
      AADOS_S3_PREFIX: pick('prefix', 'AADOS_S3_PREFIX', text('prefix', 60)),
      AADOS_S3_ACCESS_KEY: pick('accessKey', 'AADOS_S3_ACCESS_KEY', text('accessKey', 200) || saved.accessKey),
      AADOS_S3_SECRET_KEY: pick('secretKey', 'AADOS_S3_SECRET_KEY', text('secretKey', 200) || saved.secretKey),
      AADOS_S3_FORCE_PATH_STYLE: lock.forcePathStyle ? merged.AADOS_S3_FORCE_PATH_STYLE : f.get('forcePathStyle') === 'on' ? 'true' : 'false',
      AADOS_ALLOW_HTTP_HOSTS: env.AADOS_ALLOW_HTTP_HOSTS, AADOS_S3_TIMEOUT_MS: env.AADOS_S3_TIMEOUT_MS
    } as Record<string, string | undefined>,
    consoleUrl: text('consoleUrl').replace(/\/+$/, '')
  };
}
/** Endpoint + keys only (a placeholder bucket satisfies the validator), for List buckets and the no-bucket test. */
const credentialsOnly = (e: Record<string, string | undefined>) => storageConfigFromEnv({ ...e, AADOS_S3_BUCKET: 'probe-bucket' });
const listWith = async (e: Record<string, string | undefined>) => {
  const probe = credentialsOnly(e);
  if (!probe.config) throw new Error(probe.status.problem);
  return listBucketNames(probe.config);
};
/** Validator messages name env variables; on this page, name the field instead. */
const field = (m: string) => m.replace('AADOS_S3_ENDPOINT is not a valid URL', 'Endpoint must be a full URL, e.g. https://files.example.com')
  .replace('AADOS_S3_BUCKET is missing or invalid', 'Bucket name is missing or invalid (3–63 lowercase letters, digits, dots, hyphens)')
  .replace('AADOS_S3_ACCESS_KEY / AADOS_S3_SECRET_KEY missing', 'Access key and secret key are both required');
/** True when the error came from RustFS itself (not from validating the form). */
const remote = (e: unknown) => !(e instanceof Error) || '$metadata' in e || /fetch failed|ECONN|ENOTFOUND/.test(e.message);
const message = (e: unknown) => field(!remote(e) ? (e as Error).message : storageError(e));

export const actions: Actions = {
  save: async ({ request }) => {
    const f = await request.formData();
    const text = (k: string, max = 300) => String(f.get(k) ?? '').trim().slice(0, max);
    const { saved, consoleUrl } = await typed(f);
    const next = { endpoint: text('endpoint').replace(/\/+$/, ''), bucket: text('bucket', 63), region: text('region', 40), prefix: text('prefix', 60),
      forcePathStyle: f.get('forcePathStyle') === 'on', accessKey: text('accessKey', 200) || saved.accessKey, secretKey: text('secretKey', 200) || saved.secretKey, consoleUrl };
    if (f.get('clearKeys') === 'on') { next.accessKey = ''; next.secretKey = ''; }
    if (consoleUrl && !/^https?:\/\/[^\s]+$/.test(consoleUrl)) return fail(400, { error: 'Console URL must start with https://' });
    // Validate with the same rules the adapter uses (HTTPS, bucket name, both keys) before saving anything.
    // The submitted values must be valid on their own (an environment variable may override them today, but not forever).
    const probe = storageConfigFromEnv({ AADOS_S3_ENDPOINT: next.endpoint, AADOS_S3_BUCKET: next.bucket, AADOS_S3_ACCESS_KEY: next.accessKey, AADOS_S3_SECRET_KEY: next.secretKey, AADOS_S3_PREFIX: next.prefix, AADOS_ALLOW_HTTP_HOSTS: env.AADOS_ALLOW_HTTP_HOSTS });
    if (!probe.config && probe.status.problem !== 'Not configured' && !(f.get('clearKeys') === 'on' && /ACCESS_KEY/.test(probe.status.problem))) return fail(400, { error: field(probe.status.problem) });
    await updateState((s) => { s.integrations.s3 = next; });
    return { message: 'Storage settings saved.' };
  },
  // Tests what is typed (before saving). With a bucket: HEAD on that bucket only. Without one: checks endpoint + keys.
  test: async ({ request }) => {
    const { env: e } = await typed(await request.formData());
    try {
      if (!e.AADOS_S3_BUCKET) { const names = await listWith(e); return { message: `Endpoint and keys work. ${names.length} bucket(s) visible; pick one.`, buckets: names }; }
      const probe = storageConfigFromEnv(e);
      if (!probe.config) return fail(400, { error: field(probe.status.problem) });
      await createStorage(probe.config).test();
      const current = storageConfigFromEnv(s3Env(await readState())).config;
      if (current && current.endpoint === probe.config.endpoint && current.bucket === probe.config.bucket) await updateState((s) => { s.storageOk = new Date().toISOString(); });
      return { message: `Connected: bucket “${probe.config.bucket}” is reachable with these credentials.${current?.bucket === probe.config.bucket ? '' : ' Save to use it.'}` };
    } catch (err) { return fail(400, { error: message(err) }); }
  },
  // Bucket names only (ListBuckets). A key limited to one bucket may not be allowed to list; type the name instead.
  buckets: async ({ request }) => {
    const { env: e } = await typed(await request.formData());
    try { const names = await listWith(e); return { message: names.length ? `${names.length} bucket(s) visible to this key.` : 'No buckets visible to this key.', buckets: names }; }
    catch (err) { return fail(400, { error: remote(err) ? `${message(err)}. A key limited to one bucket may not be allowed to list buckets; type the name instead.` : message(err) }); }
  }
};
