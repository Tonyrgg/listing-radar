import { createHash } from 'node:crypto';
import {
  previousPropertyReceipt, previousReceiptEntry, propertyNoticeTabs, propertyReceiptKey, updateRecap,
  versionFields, versionHash, type RecordVersion, type UpdateRecap, type WorkspaceFeedItem, type WorkspacePreference,
} from '@/lib/workspace-update-model';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readPropertyThumbnails } from '@/lib/lifecycle-photos';
import { getSupabaseServiceClient } from '@/lib/supabase/service';
import { workspaceOwner, readWorkspacePreferences, latestWorkspaceSnapshot, noticeTabs, type NoticeSnapshot } from '@/lib/workspace-state';

export const dynamic = 'force-dynamic';
const itemId = z.string().min(1).max(200);
const readItem = z.object({ id: itemId, tab: z.enum(noticeTabs), expectedHash: z.string().min(1).max(100) });
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('read-property'), id: z.uuid(), tab: z.enum(propertyNoticeTabs), expectedHash: z.string().max(100).optional() }),
  z.object({ action: z.literal('favorite'), id: z.uuid(), active: z.boolean() }),
  z.object({ action: z.literal('read'), tab: z.enum(noticeTabs), id: itemId.optional() }),
  z.object({ action: z.literal('read-visible'), items: z.array(readItem).min(1).max(25) }),
]);

function currentPropertyVersion(snapshot: NoticeSnapshot, id: string): RecordVersion | undefined {
  return snapshot.mercato?.[id] ?? propertyNoticeTabs.map(tab => snapshot[tab]?.[id]).find(Boolean);
}

function feedItem(id: string, tab: WorkspaceFeedItem['tab'], version: RecordVersion, previous?: unknown, recap?: UpdateRecap): WorkspaceFeedItem {
  const fields = versionFields(version);
  return {
    id, tab, notice: previous ? 'updated' : 'new',
    title: typeof fields?.address === 'string' && fields.address.trim() ? fields.address : tab === 'notizie' ? 'Notizia' : 'Immobile',
    street: tab !== 'notizie' && typeof version === 'object' ? version.street?.trim() || null : null,
    civic: tab !== 'notizie' && typeof fields?.street_number === 'string' ? fields.street_number.trim() || null : null,
    agency: typeof fields?.agency_name === 'string' ? fields.agency_name : null,
    at: typeof version === 'object' ? version.at ?? null : null,
    createdAt: null,
    price: typeof fields?.latest_asking_price === 'number' ? fields.latest_asking_price : null,
    outcome: typeof fields?.exit_classification === 'string' ? fields.exit_classification : null,
    changes: recap?.changes ?? [],
    hash: versionHash(version),
  };
}

function noticeCreationKey(prefix: string, item: WorkspaceFeedItem, previous?: WorkspacePreference) {
  const kind = item.tab === 'notizie' ? 'news' : 'property';
  const base = `${prefix}:notice-created:${kind}:${item.id}`;
  if (!previous) return base;
  // A repeated change after a later reading is a different notification.
  const signature = createHash('sha256')
    .update(JSON.stringify([item.hash, versionHash(previous.value), previous.updated_at ?? null]))
    .digest('hex');
  return `${base}:updated:${signature}`;
}

async function recordNoticeDates(feed: Map<string, WorkspaceFeedItem>, receipts: Map<string, WorkspacePreference>) {
  const missing = new Map<string, WorkspaceFeedItem>();
  for (const [key, item] of feed) {
    const existing = receipts.get(key)?.value;
    if (typeof existing === 'string') item.createdAt = existing;
    else missing.set(key, item);
  }
  if (!missing.size) return;

  const settings = getSupabaseServiceClient().from('app_settings');
  const keys = [...missing.keys()];
  const createdAt = new Date().toISOString();
  for (let offset = 0; offset < keys.length; offset += 100) {
    const batch = keys.slice(offset, offset + 100);
    // Keep the first committed timestamp even if two open tabs see the same notice.
    const { error } = await settings.upsert(batch.map(key => ({ key, value: createdAt })), {
      onConflict: 'key', ignoreDuplicates: true,
    });
    if (error) continue;
    const saved = await settings.select('key,value').in('key', batch);
    for (const entry of saved.data ?? []) {
      const item = missing.get(entry.key);
      if (item && typeof entry.value === 'string') item.createdAt = entry.value;
    }
  }
}

export async function GET(request?: Request) {
  try {
    const owner = await workspaceOwner();
    if (!owner) return NextResponse.json({ error: 'Accesso richiesto' }, { status: 401 });
    const thumbnailIds = request && new URL(request.url).searchParams.get('thumbnails');
    if (thumbnailIds != null) {
      const ids = z.array(z.uuid()).min(1).max(25).safeParse(thumbnailIds.split(','));
      if (!ids.success) return NextResponse.json({ error: 'Elenco immobili non valido' }, { status: 400 });
      const photos = await readPropertyThumbnails([...new Set(ids.data)]);
      return NextResponse.json({ photos }, { headers: { 'Cache-Control': 'private, max-age=120' } });
    }

    const [snapshot, prefs] = await Promise.all([latestWorkspaceSnapshot(), readWorkspacePreferences(owner)]);
    const prefix = `workspace:${owner}`, receipts = new Map(prefs.map(row => [row.key, row]));
    const notices: Record<string, Record<string, string>> = Object.fromEntries(noticeTabs.map(tab => [tab, {}]));
    const updates: Record<string, Record<string, UpdateRecap>> = Object.fromEntries(noticeTabs.map(tab => [tab, {}]));
    const seenProperties = new Set<string>();
    const entries = new Map<string, WorkspaceFeedItem>();

    for (const tab of propertyNoticeTabs) {
      for (const id of Object.keys(snapshot[tab] ?? {})) {
        if (seenProperties.has(id)) continue;
        seenProperties.add(id);
        const version = currentPropertyVersion(snapshot, id)!;
        const receipt = previousPropertyReceipt(receipts, prefix, id, version);
        const previous = receipt?.value;
        if (versionHash(previous) === versionHash(version)) continue;
        const recap = previous ? updateRecap(previous, version) : undefined;
        if (recap && !recap.previousUnavailable && !recap.changes.length) continue;
        const item = feedItem(id, tab, version, previous, recap);
        notices[tab]![id] = item.notice;
        if (recap) updates[tab]![id] = recap;
        entries.set(noticeCreationKey(prefix, item, receipt), item);
      }
    }

    for (const [id, version] of Object.entries(snapshot.notizie ?? {})) {
      const receipt = previousReceiptEntry(receipts, prefix, 'notizie', id);
      const previous = receipt?.value;
      if (versionHash(previous) === versionHash(version)) continue;
      const item = feedItem(id, 'notizie', version, previous);
      notices.notizie![id] = item.notice;
      entries.set(noticeCreationKey(prefix, item, receipt), item);
    }
    await recordNoticeDates(entries, receipts);
    const feed = [...entries.values()].sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || a.title.localeCompare(b.title, 'it'));
    const favorites = prefs.filter(row => row.key.startsWith(`${prefix}:favorite:`) && row.value === true).map(row => row.key.split(':').at(-1));
    return NextResponse.json({ notices, updates, feed, favorites }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'Avvisi temporaneamente non disponibili' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  try {
    const owner = await workspaceOwner();
    if (!owner) return NextResponse.json({ error: 'Accesso richiesto' }, { status: 401 });
    const origin = request.headers.get('origin');
    if (origin && origin !== new URL(request.url).origin) return NextResponse.json({ error: 'Origine non consentita' }, { status: 403 });
    const data = input.parse(await request.json());
    const prefix = `workspace:${owner}`;
    const settings = getSupabaseServiceClient().from('app_settings');
    if (data.action === 'favorite') {
      const saved = await settings.upsert({ key: `${prefix}:favorite:${data.id}`, value: data.active }, { onConflict: 'key' });
      if (saved.error) throw saved.error;
      return NextResponse.json({ ok: true });
    }

    const snapshot = await latestWorkspaceSnapshot();
    if (data.action === 'read' && !data.id) {
      const versions = snapshot[data.tab] ?? {};
      const value = data.tab === 'notizie' ? versions : Object.fromEntries(Object.keys(versions).map(id => [id, currentPropertyVersion(snapshot, id)]));
      const saved = await settings.upsert({ key: `${prefix}:read:${data.tab}`, value }, { onConflict: 'key' });
      if (saved.error) throw saved.error;
      return NextResponse.json({ ok: true });
    }

    const items = data.action === 'read-visible' ? data.items
      : [{ id: data.id!, tab: data.tab, expectedHash: data.action === 'read-property' ? data.expectedHash : undefined }];
    const rows = new Map<string, { key: string; value: RecordVersion }>();
    for (const { id, tab, expectedHash } of items) {
      const value = tab === 'notizie' ? snapshot.notizie?.[id]
        : z.uuid().safeParse(id).success ? currentPropertyVersion(snapshot, id) : undefined;
      if (!value || (expectedHash && versionHash(value) !== expectedHash)) {
        return NextResponse.json({ error: 'Sono disponibili nuove modifiche. Aggiorna il riepilogo prima di confermare.' }, { status: 409 });
      }
      const key = tab === 'notizie' ? `${prefix}:record:notizie:${id}` : propertyReceiptKey(prefix, id);
      rows.set(key, { key, value });
    }
    const saved = await settings.upsert([...rows.values()], { onConflict: 'key' });
    if (saved.error) throw saved.error;
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: 'Salvataggio non confermato. Riprova.' }, { status: 400 });
  }
}
