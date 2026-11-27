import type { Track } from '../../core/types';
import { YouTubeSource } from './youtube';

const SPOTIFY_WEB = /open\.spotify\.com\/(track|album|playlist)\/([A-Za-z0-9]+)/i;
const SPOTIFY_URI = /spotify:(track|album|playlist):([A-Za-z0-9]+)/i;
const PLAYLIST_CAP = 50;
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_BASE = 'https://api.spotify.com/v1';
const FETCH_TIMEOUT_MS = 12_000;

interface SpotifyToken {
  access_token: string;
  expires_at: number;
}

interface SpotifyArtist {
  name: string;
}

interface SpotifyImage {
  url: string;
}

interface SpotifyTrackPayload {
  id: string;
  name: string;
  duration_ms: number;
  artists: SpotifyArtist[];
  album?: { images?: SpotifyImage[]; name?: string };
  external_urls?: { spotify?: string };
}

interface SpotifyPaging<T> {
  items: T[];
  next: string | null;
}

interface EmbedTrack {
  uri?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
}

interface EmbedEntity {
  type?: string;
  trackList?: EmbedTrack[];
}

class SpotifyApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`Spotify API HTTP ${status}: ${detail.slice(0, 200) || 'error'}`);
    this.name = 'SpotifyApiError';
  }
}

function isSpotifyForbidden(error: unknown): boolean {
  return error instanceof SpotifyApiError && error.status === 403;
}

const EMBED_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Public playlist page. Development-mode apps get 403 on playlist tracks,
 * and this page still lists title, artist, and duration.
 */
export function playlistTracksFromEmbedHtml(html: string): SpotifyTrackPayload[] {
  const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match?.[1]) return [];

  let entity: EmbedEntity | undefined;
  try {
    const json = JSON.parse(match[1]) as {
      props?: { pageProps?: { state?: { data?: { entity?: EmbedEntity } } } };
    };
    entity = json.props?.pageProps?.state?.data?.entity;
  } catch {
    return [];
  }
  if (entity?.type !== 'playlist' || !Array.isArray(entity.trackList)) return [];

  const tracks: SpotifyTrackPayload[] = [];
  for (const row of entity.trackList) {
    if (tracks.length >= PLAYLIST_CAP) break;
    const id = row.uri?.match(/^spotify:track:([A-Za-z0-9]+)$/)?.[1];
    const name = row.title?.trim();
    if (!id || !name) continue;
    const artist = row.subtitle?.trim();
    tracks.push({
      id,
      name,
      duration_ms: typeof row.duration === 'number' ? row.duration : 0,
      artists: artist ? [{ name: artist }] : [],
      external_urls: { spotify: `https://open.spotify.com/track/${id}` },
    });
  }
  return tracks;
}

async function fetchPlaylistEmbed(id: string): Promise<string> {
  const response = await fetch(
    `https://open.spotify.com/embed/playlist/${encodeURIComponent(id)}`,
    {
      headers: { 'User-Agent': EMBED_USER_AGENT, 'Accept-Language': 'en' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    },
  );
  if (!response.ok) {
    throw new Error(`Spotify playlist page HTTP ${response.status}: ${response.statusText}`);
  }
  return response.text();
}

let cachedToken: SpotifyToken | null = null;

export function isSpotifyUrl(input: string): boolean {
  return SPOTIFY_WEB.test(input) || SPOTIFY_URI.test(input);
}

export function isSpotifyAlbumUrl(input: string): boolean {
  const kind = parseSpotifyRef(input)?.kind;
  return kind === 'album';
}

export function isSpotifyPlaylistUrl(input: string): boolean {
  const kind = parseSpotifyRef(input)?.kind;
  return kind === 'playlist';
}

async function oembedTitle(spotifyUrl: string): Promise<string | null> {
  try {
    const response = await fetch(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyUrl)}`,
      { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
    );
    if (!response.ok) return null;
    const json = (await response.json()) as { title?: string };
    return json.title?.trim() || null;
  } catch {
    return null;
  }
}

function parseSpotifyRef(
  input: string,
): { kind: 'track' | 'album' | 'playlist'; id: string } | null {
  const web = input.match(SPOTIFY_WEB);
  if (web?.[1] && web[2]) {
    return { kind: web[1].toLowerCase() as 'track' | 'album' | 'playlist', id: web[2] };
  }
  const uri = input.match(SPOTIFY_URI);
  if (uri?.[1] && uri[2]) {
    return { kind: uri[1].toLowerCase() as 'track' | 'album' | 'playlist', id: uri[2] };
  }
  return null;
}

function credentials(): { id: string; secret: string } | null {
  const id = process.env.SPOTIFY_CLIENT_ID?.trim();
  const secret = process.env.SPOTIFY_CLIENT_SECRET?.trim();
  if (!id || !secret) return null;
  return { id, secret };
}

async function getToken(): Promise<string> {
  const creds = credentials();
  if (!creds) {
    throw new Error(
      'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required for Spotify playlists and albums.',
    );
  }

  if (cachedToken && Date.now() < cachedToken.expires_at) {
    return cachedToken.access_token;
  }

  const basic = Buffer.from(`${creds.id}:${creds.secret}`).toString('base64');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(
      `Spotify auth failed (HTTP ${response.status}). Check SPOTIFY_CLIENT_ID / SECRET.`,
    );
  }

  const json = (await response.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    access_token: json.access_token,
    expires_at: Date.now() + (json.expires_in - 60) * 1000,
  };
  return cachedToken.access_token;
}

async function spotifyGet<T>(path: string): Promise<T> {
  const token = await getToken();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new SpotifyApiError(response.status, body || response.statusText);
  }
  return (await response.json()) as T;
}

function artistNames(track: SpotifyTrackPayload): string {
  return (track.artists ?? [])
    .map((a) => a.name)
    .filter(Boolean)
    .join(', ');
}

function spotifyPageUrl(track: SpotifyTrackPayload): string {
  return track.external_urls?.spotify || `https://open.spotify.com/track/${track.id}`;
}

export class SpotifySource {
  constructor(private readonly youtube: YouTubeSource) {}

  async resolve(input: string, requestedBy: string): Promise<Track[]> {
    const ref = parseSpotifyRef(input.trim());
    if (!ref) return [];

    if (!credentials()) {
      if (ref.kind === 'track') {
        const pageUrl = `https://open.spotify.com/track/${ref.id}`;
        const query = (await oembedTitle(pageUrl)) ?? input;
        this.youtube.warmSearch(query);
        const fallback = await this.youtube.searchOne(query, requestedBy, {
          source: 'spotify',
          sourceUrl: pageUrl,
        });
        return fallback ? [fallback] : [];
      }
      throw new Error(
        'SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required to resolve Spotify playlists and albums.',
      );
    }

    if (ref.kind === 'track') {
      const payload = await spotifyGet<SpotifyTrackPayload>(`/tracks/${ref.id}`);
      const track = await this.matchTrack(payload, requestedBy, true);
      return track ? [track] : [];
    }

    const found: Track[] = [];
    await this.resolveCollection({ kind: ref.kind, id: ref.id }, requestedBy, (tracks) =>
      found.push(...tracks),
    );
    return found;
  }

  /**
   * Album or playlist, handed over as it matches: `onTracks` gets each run of
   * tracks the moment every track before it is settled, so the first song can
   * start while the rest are still being found, and the order stays the list's.
   * Returns how many tracks the list had and how many matched.
   */
  async resolveProgressive(
    input: string,
    requestedBy: string,
    onTracks: (tracks: Track[]) => void,
  ): Promise<{ total: number; matched: number }> {
    const ref = parseSpotifyRef(input.trim());
    if (!ref || ref.kind === 'track' || !credentials()) {
      const tracks = await this.resolve(input, requestedBy);
      if (tracks.length > 0) onTracks(tracks);
      return { total: tracks.length, matched: tracks.length };
    }
    return this.resolveCollection({ kind: ref.kind, id: ref.id }, requestedBy, onTracks);
  }

  private async resolveCollection(
    ref: { kind: 'album' | 'playlist'; id: string },
    requestedBy: string,
    onTracks: (tracks: Track[]) => void,
  ): Promise<{ total: number; matched: number }> {
    const payloads =
      ref.kind === 'album'
        ? await this.fetchAlbumTracks(ref.id)
        : await this.fetchPlaylistTracks(ref.id);

    const slice = payloads.slice(0, PLAYLIST_CAP);
    const matched = new Array<Track | null>(slice.length).fill(null);
    const settled = new Array<boolean>(slice.length).fill(false);
    let emitted = 0;
    let matchedCount = 0;
    const flush = () => {
      const run: Track[] = [];
      while (emitted < slice.length && settled[emitted]) {
        const track = matched[emitted];
        if (track) run.push(track);
        emitted += 1;
      }
      if (run.length > 0) {
        matchedCount += run.length;
        onTracks(run);
      }
    };

    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, slice.length) }, async () => {
      while (cursor < slice.length) {
        const idx = cursor;
        cursor += 1;
        const payload = slice[idx];
        try {
          matched[idx] = payload ? await this.matchTrack(payload, requestedBy) : null;
        } catch {
          matched[idx] = null;
        }
        settled[idx] = true;
        flush();
      }
    });
    await Promise.all(workers);
    return { total: slice.length, matched: matchedCount };
  }

  private async fetchAlbumTracks(id: string): Promise<SpotifyTrackPayload[]> {
    const album = await spotifyGet<{
      name: string;
      images?: SpotifyImage[];
      tracks: SpotifyPaging<SpotifyTrackPayload>;
    }>(`/albums/${id}?market=US`);

    const items: SpotifyTrackPayload[] = [...(album.tracks.items ?? [])];
    let next = album.tracks.next;
    while (next && items.length < PLAYLIST_CAP) {
      const page = await spotifyGet<SpotifyPaging<SpotifyTrackPayload>>(next.replace(API_BASE, ''));
      items.push(...page.items);
      next = page.next;
    }

    return items.map((t) => ({
      ...t,
      album: { name: album.name, images: album.images },
    }));
  }

  private async fetchPlaylistTracks(id: string): Promise<SpotifyTrackPayload[]> {
    try {
      return await this.fetchPlaylistTracksFromApi(id);
    } catch (error) {
      if (!isSpotifyForbidden(error)) throw error;
      const tracks = playlistTracksFromEmbedHtml(await fetchPlaylistEmbed(id));
      if (tracks.length === 0) {
        throw new Error('That Spotify playlist is private or has no public tracks.', {
          cause: error,
        });
      }
      return tracks;
    }
  }

  private async fetchPlaylistTracksFromApi(id: string): Promise<SpotifyTrackPayload[]> {
    const items: SpotifyTrackPayload[] = [];
    let path: string | null = `/playlists/${id}/tracks?market=US&limit=50`;

    while (path && items.length < PLAYLIST_CAP) {
      const page: SpotifyPaging<{ track: SpotifyTrackPayload | null }> = await spotifyGet(path);
      for (const row of page.items) {
        if (row.track?.id && row.track.name) items.push(row.track);
        if (items.length >= PLAYLIST_CAP) break;
      }
      path = page.next ? page.next.replace(API_BASE, '') : null;
    }
    return items;
  }

  private async matchTrack(
    payload: SpotifyTrackPayload,
    requestedBy: string,
    warm = false,
  ): Promise<Track | null> {
    const artists = artistNames(payload);
    const query = artists ? `${artists} - ${payload.name}` : payload.name;
    const thumbnail = payload.album?.images?.[0]?.url;
    if (warm) this.youtube.warmSearch(query);

    const matched = await this.youtube.searchOne(query, requestedBy, {
      source: 'spotify',
      sourceUrl: spotifyPageUrl(payload),
    });
    if (!matched) return null;

    return {
      ...matched,
      title: payload.name || matched.title,
      durationSec:
        typeof payload.duration_ms === 'number' && payload.duration_ms > 0
          ? Math.round(payload.duration_ms / 1000)
          : matched.durationSec,
      uploader: artists || matched.uploader,
      thumbnail: thumbnail || matched.thumbnail,
      source: 'spotify',
      sourceUrl: spotifyPageUrl(payload),
    };
  }
}
