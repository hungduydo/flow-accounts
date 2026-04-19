import { decrypt } from '../../utils/encryption';

export async function publishToFacebook(
  encryptedToken: string,
  pageId: string,
  caption: string,
  mediaUrls: string[],
  mediaType: string
): Promise<{ platformPostId: string }> {
  const accessToken = decrypt(encryptedToken);

  if (mediaType === 'video' && mediaUrls.length > 0) {
    // Upload video to Facebook
    const uploadRes = await fetch(`https://graph-video.facebook.com/v25.0/${pageId}/videos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_url: mediaUrls[0],
        description: caption,
        access_token: accessToken,
      }),
    });
    if (!uploadRes.ok) throw new Error(`Facebook video upload failed: ${await uploadRes.text()}`);
    const data = await uploadRes.json() as { id: string };
    return { platformPostId: data.id };
  }

  if (mediaUrls.length === 1) {
    // Single image post
    const photoRes = await fetch(`https://graph.facebook.com/v25.0/${pageId}/photos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: mediaUrls[0],
        caption,
        access_token: accessToken,
      }),
    });
    if (!photoRes.ok) throw new Error(`Facebook photo post failed: ${await photoRes.text()}`);
    const data = await photoRes.json() as { post_id?: string; id: string };
    return { platformPostId: data.post_id || data.id };
  }

  // Text-only post
  const postRes = await fetch(`https://graph.facebook.com/v25.0/${pageId}/feed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: caption, access_token: accessToken }),
  });
  if (!postRes.ok) throw new Error(`Facebook feed post failed: ${await postRes.text()}`);
  const data = await postRes.json() as { id: string };
  return { platformPostId: data.id };
}
