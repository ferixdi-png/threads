from __future__ import annotations

import hashlib
import re



def parse_count(value):
    if not value:
        return None
    value = value.strip().lower().replace("\xa0", "").replace(" ", "")
    match = re.search(r"(\d+(?:[.,]\d+)?)\s*([кkmм]?)", value)
    if not match:
        return None
    number = float(match.group(1).replace(",", "."))
    suffix = match.group(2)
    if suffix in ("к", "k"):
        number *= 1000
    elif suffix in ("м", "m"):
        number *= 1000000
    return int(number)

def extract_likes(element):
    return None

def is_playwright_connection_error(exc):
    message = str(exc).casefold()
    markers = (
        "connection closed while reading from the driver", "connection closed",
        "econnrefused", "econnreset", "connection reset", "connection refused",
        "target page, context or browser has been closed", "target closed",
        "browser has been closed", "browser disconnected", "websocket is not open",
        "websocket connection is closed", "websocket closed", "driver has been closed",
        "transport error", "broken pipe", "pipe closed", "socket hang up",
    )
    return any(marker in message for marker in markers)

TOPIC_KEYWORDS = (
    "threads", "instagram", "\u0438\u043d\u0441\u0442\u0430\u0433\u0440\u0430\u043c",
    "smm", "\u0441\u043c\u043c", "seo", "reels", "\u0440\u0438\u043b\u0441",
    "tiktok", "\u0442\u0438\u043a\u0442\u043e\u043a",
    "\u043e\u0445\u0432\u0430\u0442", "\u0442\u0440\u0430\u0444\u0438\u043a",
    "\u043c\u0430\u0440\u043a\u0435\u0442\u0438\u043d\u0433", "\u043c\u0430\u0440\u043a\u0435\u0442\u043e\u043b\u043e\u0433",
    "\u0440\u0435\u043a\u043b\u0430\u043c", "\u0442\u0430\u0440\u0433\u0435\u0442",
    "\u043f\u0440\u043e\u0434\u0432\u0438\u0436", "\u0430\u043b\u0433\u043e\u0440\u0438\u0442\u043c",
    "\u043b\u0438\u0434\u043e\u0433\u0435\u043d", "\u043a\u043e\u043d\u0432\u0435\u0440\u0441",
    "\u0432\u043e\u0440\u043e\u043d\u043a\u0430 \u043f\u0440\u043e\u0434\u0430\u0436",
    "\u0431\u043b\u043e\u0433\u0435\u0440", "\u0431\u043b\u043e\u0433\u0438\u043d\u0433",
    "\u043c\u043e\u043d\u0435\u0442\u0438\u0437\u0430\u0446", "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u0440\u0435\u043d\u0434",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442-\u043c\u0435\u043d\u0435\u0434\u0436",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442 \u043c\u0435\u043d\u0435\u0434\u0436",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442\u043c\u0435\u0439\u043a",
    "\u0442\u0430\u0440\u0433\u0435\u0442\u043e\u043b\u043e\u0433",
    "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0435\u0440",
    "\u0440\u0438\u043b\u0441\u043c\u0435\u0439\u043a\u0435\u0440",
    "ugc", "freelance",
    "creator",
    "content creator",
    "\u0438\u043d\u0444\u043b\u044e\u0435\u043d\u0441\u0435\u0440",
    "\u043a\u0440\u0435\u0430\u0442\u043e\u0440",
    "\u0432\u0438\u0434\u0435\u043e\u043c\u043e\u043d\u0442\u0430\u0436",
    "\u043c\u043e\u043d\u0442\u0430\u0436 \u0432\u0438\u0434\u0435\u043e",
    "\u0441\u0442\u043e\u0440\u0438\u0441",
    "\u0441\u0442\u043e\u0440\u0438\u0442\u0435\u043b\u043b\u0438\u043d\u0433",
    "\u043a\u043e\u043d\u0442\u0435\u043d\u0442-\u043f\u043b\u0430\u043d",
    "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0438\u043d\u0433",
    "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u043b\u043e\u0433",
    "\u044d\u043a\u0441\u043f\u0435\u0440\u0442\u043d\u044b\u0439 \u0431\u043b\u043e\u0433",
    "\u0443\u043f\u0430\u043a\u043e\u0432\u043a\u0430 \u043f\u0440\u043e\u0444\u0438\u043b\u044f",
    "\u0432\u0435\u0434\u0435\u043d\u0438\u0435 \u0431\u043b\u043e\u0433\u0430",
    "\u043f\u043e\u0438\u0441\u043a \u043a\u043b\u0438\u0435\u043d\u0442\u043e\u0432",
    "\u043f\u043e\u0438\u0441\u043a \u0437\u0430\u043a\u0430\u0437\u043e\u0432",
)

def is_relevant_topic(text_value, custom_terms=()):
    text = " ".join(
        str(text_value).casefold().replace("\u0451", "\u0435").split()
    )

    def has_any(terms):
        for term in terms:
            term = str(term).casefold().replace("\u0451", "\u0435").strip()
            if not term:
                continue
            if term.isascii():
                if re.search(r"(?<![a-z0-9])" + re.escape(term) + r"(?![a-z0-9])", text):
                    return True
            elif term in text:
                return True
        return False

    # Exclude unrelated personal-device and storage support.
    if has_any((
        "icloud", "apple id", "\u0430\u0439\u043a\u043b\u0430\u0443\u0434",
        "\u043f\u0430\u043c\u044f\u0442\u044c \u0442\u0435\u043b\u0435\u0444\u043e\u043d\u0430",
        "\u043f\u0430\u043c\u044f\u0442\u044c iphone",
        "\u043f\u0430\u043c\u044f\u0442\u044c \u0430\u0439\u0444\u043e\u043d\u0430",
        "\u0445\u0440\u0430\u043d\u0438\u043b\u0438\u0449\u0435 icloud",
    )):
        return False

    if has_any(TOPIC_KEYWORDS):
        return True


    # Related business and service promotion discussions.
    if has_any((
        "\u0443\u0441\u043b\u0443\u0433", "\u0431\u0438\u0437\u043d\u0435\u0441",
        "\u043a\u043e\u043c\u043f\u0430\u043d", "\u043c\u0430\u0433\u0430\u0437\u0438\u043d",
        "\u043f\u0440\u043e\u0435\u043a\u0442"
    )) and has_any((
        "\u043f\u0440\u043e\u0434\u0432\u0438\u0433", "\u043f\u0440\u043e\u0434\u0432\u0438\u0436",
        "\u0440\u0435\u043a\u043b\u0430\u043c", "\u043c\u0430\u0440\u043a\u0435\u0442",
        "\u043f\u0440\u0438\u0432\u043b\u0435\u0447", "\u043a\u043b\u0438\u0435\u043d\u0442",
        "\u043f\u0440\u043e\u0434\u0430\u0436", "\u0437\u0430\u043a\u0430\u0437"
    )):
        return True

    # Adjacent creator and professional discussions.
    creator_signals = (
        "\u0431\u043b\u043e\u0433", "\u043a\u043e\u043d\u0442\u0435\u043d\u0442",
        "\u0430\u0443\u0434\u0438\u0442\u043e\u0440", "\u043f\u043e\u0434\u043f\u0438\u0441\u0447\u0438\u043a",
        "\u044d\u043a\u0441\u043f\u0435\u0440\u0442", "\u043a\u0440\u0435\u0430\u0442\u043e\u0440",
        "\u043f\u043e\u0440\u0442\u0444\u043e\u043b\u0438\u043e", "\u0434\u0438\u0437\u0430\u0439\u043d",
        "\u0444\u0440\u0438\u043b\u0430\u043d\u0441", "\u0432\u0438\u0434\u0435\u043e",
        "\u0441\u0442\u043e\u0440\u0438\u0441", "\u0441\u043e\u0446\u0441\u0435\u0442",
        "\u043b\u0438\u0447\u043d\u044b\u0439 \u0431\u0440\u0435\u043d\u0434", "ugc", "creator"
    )
    professional_signals = (
        "\u0440\u0430\u0437\u0432\u0438\u0432", "\u0440\u0430\u0431\u043e\u0442",
        "\u0443\u0441\u043b\u0443\u0433", "\u043a\u043b\u0438\u0435\u043d\u0442",
        "\u0437\u0430\u043a\u0430\u0437", "\u043f\u0440\u043e\u0434\u0430\u0436",
        "\u0431\u0438\u0437\u043d\u0435\u0441", "\u043f\u0440\u043e\u0435\u043a\u0442",
        "\u043f\u0440\u043e\u0434\u0432\u0438\u0436", "\u0440\u0435\u043a\u043b\u0430\u043c",
        "\u0437\u0430\u0440\u0430\u0431\u043e\u0442", "\u0434\u043e\u0445\u043e\u0434",
        "\u043f\u043e\u0438\u0441\u043a", "\u043f\u0440\u043e\u0434\u0443\u043a\u0442",
        "\u043c\u043e\u043d\u0435\u0442\u0438\u0437", "\u043f\u0440\u0435\u0434\u043f\u0440\u0438\u043d\u0438\u043c"
    )
    if has_any(creator_signals) and has_any(professional_signals):
        return True

    business = (
        "\u0431\u0438\u0437\u043d\u0435\u0441", "\u0431\u0440\u0435\u043d\u0434",
        "\u043c\u0430\u0433\u0430\u0437\u0438\u043d", "\u043a\u043e\u043c\u043f\u0430\u043d",
        "\u0443\u0441\u043b\u0443\u0433", "\u043f\u0440\u043e\u0435\u043a\u0442",
        "\u043a\u043b\u0438\u0435\u043d\u0442", "\u0437\u0430\u043a\u0430\u0437\u0447\u0438\u043a",
        "\u043f\u0440\u043e\u0434\u0430\u0436", "\u0440\u0435\u043a\u043b\u0430\u043c",
        "\u043c\u0430\u0440\u043a\u0435\u0442\u0438\u043d\u0433", "\u043f\u0440\u043e\u0434\u0432\u0438\u0436",
        "\u0442\u043e\u0432\u0430\u0440", "\u043a\u0430\u0442\u0430\u043b\u043e\u0433",
        "\u043c\u0430\u0440\u043a\u0435\u0442\u043f\u043b\u0435\u0439\u0441",
    )
    social = (
        "instagram", "threads", "smm", "reels",
        "\u0438\u043d\u0441\u0442\u0430\u0433\u0440\u0430\u043c", "\u0431\u043b\u043e\u0433",
        "\u0431\u043b\u043e\u0433\u0435\u0440", "\u0441\u043e\u0446\u0441\u0435\u0442",
        "\u043f\u043e\u0434\u043f\u0438\u0441\u0447\u0438\u043a", "\u0430\u0443\u0434\u0438\u0442\u043e\u0440\u0438\u044f",
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0432\u0438\u0434\u0435\u043e",
    )

    # Find-client and sales discussions.
    if has_any((
        "\u043a\u043b\u0438\u0435\u043d\u0442", "\u043b\u0438\u0434",
        "\u0437\u0430\u044f\u0432\u043a", "\u0437\u0430\u043a\u0430\u0437\u0447\u0438\u043a",
    )) and has_any((
        "\u0438\u0449\u0443", "\u0433\u0434\u0435 \u0438\u0441\u043a\u0430\u0442\u044c",
        "\u043f\u0440\u0438\u0432\u043b\u0435\u0447", "\u043d\u0430\u0439\u0442\u0438",
        "\u043f\u043e\u043b\u0443\u0447\u0430\u0442\u044c", "\u043f\u043e\u0438\u0441\u043a",
        "\u043f\u0440\u043e\u0434\u0430\u0432", "\u043f\u0440\u043e\u0434\u0430\u0436",
        "\u0443\u0441\u043b\u0443\u0433", "\u0431\u0438\u0437\u043d\u0435\u0441",
    )):
        return True

    # Generic content / design / catalogs require professional context.
    if has_any((
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0432\u0438\u0437\u0443\u0430\u043b",
        "\u0434\u0438\u0437\u0430\u0439\u043d", "\u0432\u0438\u0434\u0435\u043e",
        "\u043a\u0430\u0442\u0430\u043b\u043e\u0433", "\u043a\u0430\u0440\u0442\u043e\u0447\u043a\u0438 \u0442\u043e\u0432\u0430\u0440\u043e\u0432",
    )) and has_any(business + social):
        return True

    # Blog income and monetization.
    if has_any((
        "\u0437\u0430\u0440\u0430\u0431\u0430\u0442", "\u0434\u043e\u0445\u043e\u0434",
        "\u043c\u043e\u043d\u0435\u0442\u0438\u0437", "\u043f\u0435\u0440\u0432\u044b\u0435 \u0434\u0435\u043d\u044c\u0433\u0438",
    )) and has_any(social):
        return True

    # Relevant digital-role vacancies and recommendations.
    if has_any((
        "\u0438\u0449\u0443", "\u0438\u0449\u0435\u043c", "\u043d\u0443\u0436\u0435\u043d",
        "\u043d\u0443\u0436\u043d\u0430", "\u0432\u0430\u043a\u0430\u043d\u0441\u0438\u044f",
        "\u0440\u0435\u043a\u043e\u043c\u0435\u043d\u0434\u0430\u0446\u0438\u0438", "\u0442\u0440\u0435\u0431\u0443\u0435\u0442\u0441\u044f",
    )) and has_any((
        "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0441\u043c\u043c", "smm",
        "\u0434\u0438\u0437\u0430\u0439\u043d\u0435\u0440", "\u043c\u043e\u043d\u0442\u0430\u0436",
        "\u0432\u0438\u0434\u0435\u043e\u0433\u0440\u0430\u0444", "\u0440\u0435\u0434\u0430\u043a\u0442\u043e\u0440",
        "\u043a\u043e\u043f\u0438\u0440\u0430\u0439\u0442\u0435\u0440", "\u043c\u0430\u0440\u043a\u0435\u0442\u043e\u043b\u043e\u0433",
    )):
        return True

    if has_any(custom_terms) and has_any(business + social):
        return True

    return False

def extract_posts(page, settings, stop_event, log):
    results = []
    seen_here = set()
    locator = page.locator('[data-pressable-container="true"]')
    count = min(locator.count(), 120)
    log(f"Сканирую ленту: найдено элементов {count}")

    for i in range(count):
        if stop_event.is_set():
            break
        try:
            element = locator.nth(i)

            # Настраиваемый фильтр ответов внутри чужих веток.
            if settings["skip_replies_inside_threads"]:
                is_reply = element.evaluate("""
                    e => !!e.parentElement?.parentElement?.hasAttribute('data-threadline-target')
                """, timeout=3500)
                if is_reply:
                    continue

            if settings["skip_posts_with_media"]:
                has_media = element.evaluate("""
                    e => {
                        const imgs = [...e.querySelectorAll('img')];
                        const postImage = imgs.some(img => {
                            const alt = (img.getAttribute('alt') || '').toLowerCase();
                            const isAvatar = /\\u0444\\u043e\\u0442\\u043e\\s+\\u043f\\u0440\\u043e\\u0444\\u0438\\u043b\\u044f|profile picture|profile photo|profile image/i.test(alt) || alt.includes('avatar');
                            return !isAvatar && img.naturalWidth > 0 && img.naturalHeight > 0;
                        });
                        return postImage || !!e.querySelector('video');
                    }
                """, timeout=3500)
                if has_media:
                    continue

            text = element.evaluate("(e) => e.innerText || ''", timeout=3500).strip()
            if len(text) < settings["minimum_text_length"]:
                continue

            text_folded = text.casefold()
            # Stop words take priority over SEO matches.
            if any(term.casefold() in text_folded for term in settings["stop_words"]):
                continue
            if not is_relevant_topic(text, settings["seo_keywords"]):
                continue

            links = element.locator("a[href]")
            url = ""
            author = ""

            for j in range(min(links.count(), 30)):
                link = links.nth(j)
                href = link.get_attribute("href") or ""
                link_text = ""
                try:
                    link_text = link.inner_text(timeout=500).strip()
                except Exception as exc:
                    if is_playwright_connection_error(exc):
                        raise
                    pass

                if not author and link_text and len(link_text) < 60:
                    if "/@" in href or href.startswith("/@"):
                        author = link_text

                if "/post/" in href:
                    url = href if href.startswith("http") else "https://www.threads.com" + href
                    break

            clean_text = text[:3000]
            key = url.split("?")[0] if url else hashlib.sha256(
                clean_text.encode("utf-8", errors="ignore")
            ).hexdigest()

            if key in seen_here:
                continue
            seen_here.add(key)

            results.append({
                "key": key,
                "author": author or "Автор не определён",
                "text": clean_text,
                "url": url,
                "likes": extract_likes(element),
            })
        except Exception as exc:
            if is_playwright_connection_error(exc):
                raise
            log(f"Не удалось прочитать элемент: {str(exc)[:140]}")

    return results
