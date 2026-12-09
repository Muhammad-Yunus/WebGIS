import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface RustfsHealthInfo {
  configured: boolean;
  connected: boolean;
  endpoint?: string;
  bucket: string;
  engine: 'rustfs-s3' | 'local-staging';
  error?: string;
}

const LOCAL_STAGING_DIR = path.resolve(process.cwd(), '.webgis-storage');

let s3Client: S3Client | null = null;
let rustfsConnected = false;
let rustfsError: string | undefined;

export function isRustfsConfigured(): boolean {
  return Boolean(
    process.env.RUSTFS_ENDPOINT &&
      process.env.RUSTFS_ACCESS_KEY &&
      process.env.RUSTFS_SECRET_KEY
  );
}

export function getRustfsBucket(): string {
  return process.env.RUSTFS_BUCKET || 'webgis-datasets';
}

function sanitizeStorageKey(key: string): string {
  const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.includes('..') || cleaned.length === 0) {
    throw new Error('Invalid storage key');
  }
  return cleaned;
}

function resolveLocalPath(storageKey: string): string {
  const clean = sanitizeStorageKey(storageKey);
  const full = path.resolve(LOCAL_STAGING_DIR, clean);
  if (!full.startsWith(LOCAL_STAGING_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return full;
}

export async function initRustfs(): Promise<RustfsHealthInfo> {
  const bucket = getRustfsBucket();
  if (!fs.existsSync(LOCAL_STAGING_DIR)) {
    fs.mkdirSync(LOCAL_STAGING_DIR, { recursive: true });
  }

  if (!isRustfsConfigured()) {
    return {
      configured: false,
      connected: false,
      bucket,
      engine: 'local-staging',
    };
  }

  try {
    s3Client = new S3Client({
      endpoint: process.env.RUSTFS_ENDPOINT,
      region: process.env.RUSTFS_REGION || 'us-east-1',
      credentials: {
        accessKeyId: process.env.RUSTFS_ACCESS_KEY!,
        secretAccessKey: process.env.RUSTFS_SECRET_KEY!,
      },
      forcePathStyle: process.env.RUSTFS_FORCE_PATH_STYLE !== 'false',
    });

    try {
      await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
    } catch {
      await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));
    }

    rustfsConnected = true;
    rustfsError = undefined;
    return {
      configured: true,
      connected: true,
      endpoint: process.env.RUSTFS_ENDPOINT,
      bucket,
      engine: 'rustfs-s3',
    };
  } catch (err) {
    rustfsConnected = false;
    rustfsError = err instanceof Error ? err.message : 'RustFS connection failed';
    return {
      configured: true,
      connected: false,
      endpoint: process.env.RUSTFS_ENDPOINT,
      bucket,
      engine: 'local-staging',
      error: rustfsError,
    };
  }
}

export async function getRustfsHealth(): Promise<RustfsHealthInfo> {
  const bucket = getRustfsBucket();
  if (!isRustfsConfigured()) {
    return { configured: false, connected: false, bucket, engine: 'local-staging' };
  }
  if (!s3Client) {
    return initRustfs();
  }
  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
    rustfsConnected = true;
    return {
      configured: true,
      connected: true,
      endpoint: process.env.RUSTFS_ENDPOINT,
      bucket,
      engine: 'rustfs-s3',
    };
  } catch (err) {
    rustfsConnected = false;
    return {
      configured: true,
      connected: false,
      endpoint: process.env.RUSTFS_ENDPOINT,
      bucket,
      engine: 'local-staging',
      error: err instanceof Error ? err.message : 'RustFS unreachable',
    };
  }
}

export async function createMultipartStorageUpload(
  storageKey: string,
  contentType: string
): Promise<{ s3UploadId: string | null }> {
  const cleanKey = sanitizeStorageKey(storageKey);
  if (s3Client && rustfsConnected) {
    const resp = await s3Client.send(
      new CreateMultipartUploadCommand({
        Bucket: getRustfsBucket(),
        Key: cleanKey,
        ContentType: contentType || 'application/octet-stream',
      })
    );
    return { s3UploadId: resp.UploadId ?? null };
  }

  // Local staging directory for chunks when RUSTFS_ENDPOINT is not configured
  const partDir = resolveLocalPath(`_multipart/${cleanKey.replace(/\//g, '_')}`);
  fs.mkdirSync(partDir, { recursive: true });
  return { s3UploadId: `local-${crypto.randomUUID()}` };
}

export async function uploadStoragePart(
  storageKey: string,
  s3UploadId: string,
  partNumber: number,
  body: Buffer
): Promise<{ etag: string; sha256: string }> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');

  if (s3Client && rustfsConnected && !s3UploadId.startsWith('local-')) {
    const resp = await s3Client.send(
      new UploadPartCommand({
        Bucket: getRustfsBucket(),
        Key: cleanKey,
        UploadId: s3UploadId,
        PartNumber: partNumber,
        Body: body,
        ContentLength: body.length,
      })
    );
    return {
      etag: (resp.ETag ?? `"${sha256.slice(0, 16)}"`).replace(/"/g, ''),
      sha256,
    };
  }

  const partDir = resolveLocalPath(`_multipart/${cleanKey.replace(/\//g, '_')}`);
  fs.mkdirSync(partDir, { recursive: true });
  const partFile = path.resolve(partDir, `part_${String(partNumber).padStart(6, '0')}`);
  if (!partFile.startsWith(partDir + path.sep)) {
    throw new Error('Invalid part path');
  }
  fs.writeFileSync(partFile, body);
  return { etag: sha256.slice(0, 32), sha256 };
}

export async function completeMultipartStorageUpload(
  storageKey: string,
  s3UploadId: string,
  parts: Array<{ partNumber: number; etag: string }>
): Promise<{ sha256: string; sizeBytes: number; storageUrl: string }> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);

  if (s3Client && rustfsConnected && !s3UploadId.startsWith('local-')) {
    await s3Client.send(
      new CompleteMultipartUploadCommand({
        Bucket: getRustfsBucket(),
        Key: cleanKey,
        UploadId: s3UploadId,
        MultipartUpload: {
          Parts: sorted.map((p) => ({
            PartNumber: p.partNumber,
            ETag: p.etag.startsWith('"') ? p.etag : `"${p.etag}"`,
          })),
        },
      })
    );
    const obj = await s3Client.send(
      new GetObjectCommand({ Bucket: getRustfsBucket(), Key: cleanKey })
    );
    const len = Number(obj.ContentLength ?? 0);
    return {
      sha256: sorted.map((p) => p.etag).join(':').slice(0, 64),
      sizeBytes: len,
      storageUrl: `s3://${getRustfsBucket()}/${cleanKey}`,
    };
  }

  // Assemble local staging parts cleanly
  const partDir = resolveLocalPath(`_multipart/${cleanKey.replace(/\//g, '_')}`);
  const finalFile = resolveLocalPath(cleanKey);
  fs.mkdirSync(path.dirname(finalFile), { recursive: true });

  const hash = crypto.createHash('sha256');
  const writeStream = fs.createWriteStream(finalFile);
  let sizeBytes = 0;

  for (const p of sorted) {
    const partFile = path.resolve(partDir, `part_${String(p.partNumber).padStart(6, '0')}`);
    if (!partFile.startsWith(partDir + path.sep)) throw new Error('Invalid part path');
    const buf = fs.readFileSync(partFile);
    hash.update(buf);
    sizeBytes += buf.length;
    writeStream.write(buf);
  }
  await new Promise<void>((resolve, reject) => {
    writeStream.on('finish', resolve);
    writeStream.on('error', reject);
    writeStream.end();
  });
  fs.rmSync(partDir, { recursive: true, force: true });

  return {
    sha256: hash.digest('hex'),
    sizeBytes,
    storageUrl: `staging://${getRustfsBucket()}/${cleanKey}`,
  };
}

export async function abortMultipartStorageUpload(
  storageKey: string,
  s3UploadId: string | null
): Promise<void> {
  const cleanKey = sanitizeStorageKey(storageKey);
  if (s3Client && rustfsConnected && s3UploadId && !s3UploadId.startsWith('local-')) {
    await s3Client.send(
      new AbortMultipartUploadCommand({
        Bucket: getRustfsBucket(),
        Key: cleanKey,
        UploadId: s3UploadId,
      })
    );
    return;
  }
  const partDir = resolveLocalPath(`_multipart/${cleanKey.replace(/\//g, '_')}`);
  fs.rmSync(partDir, { recursive: true, force: true });
}

export async function putStorageBuffer(
  storageKey: string,
  buf: Buffer,
  contentType: string
): Promise<{ sha256: string; storageUrl: string }> {
  const cleanKey = sanitizeStorageKey(storageKey);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  if (s3Client && rustfsConnected) {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: getRustfsBucket(),
        Key: cleanKey,
        Body: buf,
        ContentType: contentType,
        ContentLength: buf.length,
      })
    );
    return { sha256, storageUrl: `s3://${getRustfsBucket()}/${cleanKey}` };
  }

  const finalFile = resolveLocalPath(cleanKey);
  fs.mkdirSync(path.dirname(finalFile), { recursive: true });
  fs.writeFileSync(finalFile, buf);
  return { sha256, storageUrl: `staging://${getRustfsBucket()}/${cleanKey}` };
}

export async function getStorageStream(storageKey: string): Promise<{
  stream: Readable;
  contentLength?: number;
  contentType?: string;
}> {
  const cleanKey = sanitizeStorageKey(storageKey);
  if (s3Client && rustfsConnected) {
    const resp = await s3Client.send(
      new GetObjectCommand({ Bucket: getRustfsBucket(), Key: cleanKey })
    );
    if (!resp.Body) throw new Error('Object not found in RustFS');
    return {
      stream: resp.Body as Readable,
      contentLength: resp.ContentLength,
      contentType: resp.ContentType,
    };
  }

  const finalFile = resolveLocalPath(cleanKey);
  if (!fs.existsSync(finalFile)) {
    throw new Error('Object not found in storage');
  }
  const stat = fs.statSync(finalFile);
  return {
    stream: fs.createReadStream(finalFile),
    contentLength: stat.size,
    contentType: cleanKey.endsWith('.tif') || cleanKey.endsWith('.tiff') ? 'image/tiff' : 'application/octet-stream',
  };
}

export async function getStoragePresignedDownloadUrl(storageKey: string): Promise<string | null> {
  const cleanKey = sanitizeStorageKey(storageKey);
  if (s3Client && rustfsConnected) {
    return getSignedUrl(
      s3Client,
      new GetObjectCommand({ Bucket: getRustfsBucket(), Key: cleanKey }),
      { expiresIn: 900 }
    );
  }
  return null;
}

export async function deleteStorageObject(storageKey: string): Promise<void> {
  const cleanKey = sanitizeStorageKey(storageKey);
  if (s3Client && rustfsConnected) {
    await s3Client.send(
      new DeleteObjectCommand({ Bucket: getRustfsBucket(), Key: cleanKey })
    );
    return;
  }
  const finalFile = resolveLocalPath(cleanKey);
  if (fs.existsSync(finalFile)) {
    fs.unlinkSync(finalFile);
  }
}
