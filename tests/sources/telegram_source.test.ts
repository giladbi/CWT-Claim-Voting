import { describe, expect, it, vi } from "vitest";
import { createTelegramFetcher } from "../../src/sources/telegram.js";
import { SourceFetchError } from "../../src/sources/types.js";

// Self made fixture. The channel and the posts are invented, but the markup
// follows the shape of the real public preview page.

function widgetHtml(params: {
  channel: string;
  postId: number;
  author: string;
  datetime: string;
  bodyHtml: string;
}): string {
  return `
    <div class="tgme_widget_message_wrap js-widget_message_wrap">
      <div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="${params.channel}/${params.postId}" data-view="tgme_widget_message">
        <div class="tgme_widget_message_bubble">
          <div class="tgme_widget_message_author accent_color">
            <a class="tgme_widget_message_owner_name" href="https://t.me/${params.channel}">
              <span dir="auto">${params.author}</span>
            </a>
          </div>
          <div class="tgme_widget_message_text js-message_text" dir="auto">${params.bodyHtml}</div>
          <div class="tgme_widget_message_footer compact js-message_footer">
            <div class="tgme_widget_message_info short js-message_info">
              <span class="tgme_widget_message_date">
                <time datetime="${params.datetime}" class="time">12:03</time>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>`;
}

function pageHtml(widgets: string[]): string {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Harbor Watch</title></head>
<body>
  <main class="tgme_main">
    <div class="tgme_channel_info">
      <div class="tgme_channel_info_header">
        <div class="tgme_channel_info_header_title">Harbor Watch</div>
      </div>
    </div>
    <section class="tgme_channel_history js-message_history">
      ${widgets.join("\n")}
    </section>
  </main>
</body>
</html>`;
}

const TWO_POSTS = pageHtml([
  widgetHtml({
    channel: "harborwatch",
    postId: 101,
    author: "Harbor Watch",
    datetime: "2026-12-14T09:15:00+00:00",
    bodyHtml: "Dock crane inspections start on Monday. Expect short delays at berth four.",
  }),
  widgetHtml({
    channel: "harborwatch",
    postId: 102,
    author: "Harbor Watch",
    datetime: "2026-12-14T18:03:00+00:00",
    bodyHtml:
      "The north pier reopens on Friday at 06:00 UTC.<br>Ferry line B returns to its winter timetable.<br>Check the notice board before you sail.",
  }),
]);

const EMPTY_TEXT_PAGE = pageHtml([
  widgetHtml({
    channel: "harborwatch",
    postId: 205,
    author: "Harbor Watch",
    datetime: "2026-12-14T20:00:00+00:00",
    bodyHtml: "Notice soon.",
  }),
]);

const PRIVATE_PAGE = pageHtml([]);

const MALFORMED_PAGE = "<html><body><h1>Upstream error</h1><p>Try later.</p></body></html>";

function responseWith(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function fetcherReturning(html: string, status = 200) {
  const fetchImpl = vi.fn(async () => responseWith(html, status));
  return { fetchImpl, fetcher: createTelegramFetcher({ fetchImpl }) };
}

async function expectSourceError(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(SourceFetchError);
  await promise.catch((err: unknown) => {
    expect((err as SourceFetchError).code).toBe(code);
  });
}

describe("telegram source: canHandle", () => {
  const fetcher = createTelegramFetcher({ fetchImpl: vi.fn() });

  it("accepts post links on both hosts", () => {
    expect(fetcher.canHandle("https://t.me/harborwatch/102")).toBe(true);
    expect(fetcher.canHandle("https://telegram.me/harborwatch/102")).toBe(true);
    expect(fetcher.canHandle("https://www.t.me/harborwatch/102")).toBe(true);
    expect(fetcher.canHandle("http://t.me/harborwatch/102")).toBe(true);
  });

  it("accepts a channel preview link so fetch can explain the missing id", () => {
    expect(fetcher.canHandle("https://t.me/s/harborwatch")).toBe(true);
  });

  it("rejects other hosts and non post links", () => {
    expect(fetcher.canHandle("https://example.com/harborwatch/102")).toBe(false);
    expect(fetcher.canHandle("https://t.me/harborwatch")).toBe(false);
    expect(fetcher.canHandle("https://t.me/harborwatch/about")).toBe(false);
    expect(fetcher.canHandle("not a url")).toBe(false);
  });
});

describe("telegram source: fetch", () => {
  it("reads the requested post out of a page that holds two posts", async () => {
    const { fetchImpl, fetcher } = fetcherReturning(TWO_POSTS);

    const source = await fetcher.fetch("https://t.me/harborwatch/102");

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://t.me/s/harborwatch?before=103");

    expect(source.kind).toBe("telegram");
    expect(source.url).toBe("https://t.me/harborwatch/102");
    expect(source.externalId).toBe("harborwatch/102");
    expect(source.textOrigin).toBe("post_text");
    expect(source.authorHandle).toBe("Harbor Watch");
    expect(source.postedAt).toBe("2026-12-14T18:03:00.000Z");
    expect(source.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    expect(source.text).toContain("The north pier reopens on Friday");
    expect(source.text).not.toContain("Dock crane inspections");
    // Line breaks inside the message are kept.
    expect(source.text.split("\n").length).toBeGreaterThan(1);
  });

  it("rejects a channel preview link with a clear unsupported_url error", async () => {
    const { fetchImpl, fetcher } = fetcherReturning(TWO_POSTS);

    await expectSourceError(fetcher.fetch("https://t.me/s/harborwatch"), "unsupported_url");

    const error = await fetcher.fetch("https://t.me/s/harborwatch").catch((err: unknown) => err);
    expect((error as SourceFetchError).message).toContain("single post link");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports not_found when the page has posts but not the requested id", async () => {
    const { fetcher } = fetcherReturning(TWO_POSTS);

    await expectSourceError(fetcher.fetch("https://t.me/harborwatch/999"), "not_found");
  });

  it("reports private when the page has no post widgets", async () => {
    const { fetcher } = fetcherReturning(PRIVATE_PAGE);

    await expectSourceError(fetcher.fetch("https://t.me/harborwatch/102"), "private");
  });

  it("reports empty_text when the post text is under 20 characters", async () => {
    const { fetcher } = fetcherReturning(EMPTY_TEXT_PAGE);

    await expectSourceError(fetcher.fetch("https://t.me/harborwatch/205"), "empty_text");
  });

  it("reports bad_response for a page that is not a Telegram preview", async () => {
    const { fetcher } = fetcherReturning(MALFORMED_PAGE);

    await expectSourceError(fetcher.fetch("https://t.me/harborwatch/102"), "bad_response");
  });

  it("reports network when fetch throws", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    const fetcher = createTelegramFetcher({ fetchImpl });

    await expectSourceError(fetcher.fetch("https://t.me/harborwatch/102"), "network");
  });
});
