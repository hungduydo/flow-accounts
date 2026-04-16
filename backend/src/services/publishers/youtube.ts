import { google } from 'googleapis';
import { Readable } from 'stream';
import { decrypt } from '../../utils/encryption';

export async function publishToYouTube(
  encryptedAccessToken: string,
  encryptedRefreshToken: string | null,
  caption: string,
  mediaUrls: string[],
  mediaType: string
): Promise<{ platformPostId: string }> {
  if (mediaType !== 'video') {
    throw new Error('YouTube only supports video uploads');
  }
  if (!mediaUrls[0]) {
    throw new Error('Video URL is required for YouTube');
  }

  const accessToken = decrypt(encryptedAccessToken);
  const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
  );

  const credentials: Record<string, string> = { access_token: accessToken };
  if (encryptedRefreshToken) {
    credentials.refresh_token = decrypt(encryptedRefreshToken);
  }
  oauth2Client.setCredentials(credentials);

  const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

  // Fetch the video from URL to stream it
  const videoRes = await fetch(mediaUrls[0]);
  if (!videoRes.ok) throw new Error(`Failed to fetch video from URL: ${videoRes.status}`);

  const contentLength = videoRes.headers.get('content-length');
  const videoStream = Readable.fromWeb(videoRes.body as any);

  const uploadRes = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title: caption.slice(0, 100) || 'Untitled',
        description: caption,
      },
      status: {
        privacyStatus: 'public',
      },
    },
    media: {
      mimeType: 'video/*',
      body: videoStream,
    },
  }, {
    // Enable resumable upload for large files
    onUploadProgress: (evt) => {
      const progress = contentLength
        ? Math.round((evt.bytesRead / parseInt(contentLength)) * 100)
        : 0;
      console.log(`YouTube upload progress: ${progress}%`);
    },
  });

  if (!uploadRes.data.id) throw new Error('YouTube upload returned no video ID');
  return { platformPostId: uploadRes.data.id };
}
