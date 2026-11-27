// The browser's half of an upload (slice 2c, UP-2): the fingerprint of the content, the announcement,
// and the bytes with progress (fetch cannot report upload progress; XMLHttpRequest can).
'use client';
import type { AnnounceInput, AnnounceResult, FileTile } from '@elisapart/core';
import { api, ApiError, currentShownView, type ErrorDetail } from './api';

export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const announce = (uploadId: string, input: AnnounceInput) =>
  api<AnnounceResult>(`/uploads/${uploadId}`, { method: 'PUT', body: input });

type Answer = { data?: FileTile; error?: { code: string; message: string; details?: ErrorDetail[] } };
function parseAnswer(text: string): Answer | null {
  try {
    return JSON.parse(text) as Answer;
  } catch {
    return null;
  }
}

/** Sends the bytes; `onProgress` gets 0…1. Answers the stored file. */
export function sendContent(uploadId: string, file: Blob, onProgress: (share: number) => void): Promise<FileTile> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `/api/v1/uploads/${uploadId}/content`);
    request.setRequestHeader('content-type', 'application/octet-stream');
    const view = currentShownView();
    if (view) request.setRequestHeader('x-view-as', view);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onerror = () => reject(new ApiError('NETWORK', 0, 'No connection'));
    request.onload = () => {
      const payload = parseAnswer(request.responseText);
      if (request.status >= 200 && request.status < 300 && payload?.data) {
        onProgress(1);
        resolve(payload.data);
        return;
      }
      const error = payload?.error;
      reject(new ApiError(error?.code ?? 'INTERNAL_ERROR', request.status, error?.message ?? request.statusText, error?.details ?? []));
    };
    request.send(file);
  });
}

/** "1,2 MB" / "820 KB": how a size reads, in the person's language. */
export function formatSize(bytes: number, locale: string): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: unit >= 2 ? 1 : 0 }).format(value)} ${units[unit]}`;
}
