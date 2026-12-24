import { ApiResponseError, TwitterApi, type SendTweetV2Params } from "twitter-api-v2";
import type { BotMessage, PublishResult } from "../types";
import { formatForPlainText } from "../formatter";

const MAX_PHOTOS_PER_TWEET = 4;

type MediaIdTuple =
  | [string]
  | [string, string]
  | [string, string, string]
  | [string, string, string, string];

function getClient(): TwitterApi {
  const appKey = process.env.TWITTER_API_KEY;
  const appSecret = process.env.TWITTER_API_SECRET;
  const accessToken = process.env.TWITTER_ACCESS_TOKEN;
  const accessSecret = process.env.TWITTER_ACCESS_SECRET;
  if (!appKey || !appSecret || !accessToken || !accessSecret) {
    throw new Error(
      "Twitter credentials are not set (TWITTER_API_KEY, TWITTER_API_SECRET, TWITTER_ACCESS_TOKEN, TWITTER_ACCESS_SECRET)"
    );
  }
  return new TwitterApi({ appKey, appSecret, accessToken, accessSecret });
}

async function fetchPhotoBuffer(url: string): Promise<Buffer> {
  // Telegram file URLs contain the bot token. Never forward fetch errors.
  const downloadFailed = () => {
    throw new Error("הורדת תמונה מטלגרם נכשלה");
  };
  const res = await fetch(url).catch(downloadFailed);
  if (!res.ok) throw new Error(`הורדת תמונה מטלגרם נכשלה (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer().catch(downloadFailed));
}

function twitterError(stage: string, error: unknown): string {
  if (!(error instanceof ApiResponseError)) {
    return error instanceof Error ? `${stage}: ${error.message}` : stage;
  }
  const detail = error.data?.detail ?? error.data?.title;
  return `${stage} (HTTP ${error.code})${typeof detail === "string" ? ": " + detail : ""}`;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function publishToTwitter(
  message: BotMessage,
  photoUrls: string[]
): Promise<PublishResult> {
  let stage = "הגדרת חשבון טוויטר";
  try {
    const client = getClient();
    const text = formatForPlainText(message.text);
    stage = "יצירת פוסט";

    if (photoUrls.length === 0) {
      await client.v2.tweet(text);
      return { platform: "twitter", success: true };
    }

    // Upload all photos first so a partial failure aborts the whole publish.
    stage = "העלאת תמונה לטוויטר";
    const mediaIds = await Promise.all(
      photoUrls.map(async (url) => {
        const buf = await fetchPhotoBuffer(url);
        return client.v2.uploadMedia(buf, {
          media_type: "image/jpeg",
          media_category: "tweet_image",
        });
      })
    );

    const mediaChunks = chunk(mediaIds, MAX_PHOTOS_PER_TWEET);
    const total = mediaChunks.length;

    let previousId: string | undefined;
    for (let i = 0; i < total; i++) {
      const isFirst = i === 0;
      const chunkText = isFirst
        ? total === 1
          ? text
          : `${text}\n(1/${total})`
        : `(${i + 1}/${total})`;

      const payload: SendTweetV2Params = {
        media: { media_ids: mediaChunks[i] as MediaIdTuple },
      };
      if (!isFirst && previousId) {
        payload.reply = { in_reply_to_tweet_id: previousId };
      }

      stage = `יצירת פוסט ${i + 1}/${total}`;
      const result = await client.v2.tweet(chunkText, payload);
      previousId = result.data.id;
    }

    return { platform: "twitter", success: true };
  } catch (error) {
    return {
      platform: "twitter",
      success: false,
      error: twitterError(stage, error),
    };
  }
}
