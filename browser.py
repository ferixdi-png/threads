from playwright.sync_api import sync_playwright

CDP_URL = "http://127.0.0.1:9222"

def main():
    with sync_playwright() as p:
        print("Подключаемся к Яндекс Браузеру...")

        browser = p.chromium.connect_over_cdp(CDP_URL)
        contexts = browser.contexts

        if not contexts:
            print("Не найден контекст браузера.")
            return

        pages = []
        for context in contexts:
            pages.extend(context.pages)

        if not pages:
            print("Не найдено открытых вкладок.")
            return

        print(f"\nНайдено вкладок: {len(pages)}")

        for i, page in enumerate(pages):
            try:
                print(f"\n[{i}] {page.title()}")
                print("URL:", page.url)
            except Exception as e:
                print(f"\n[{i}] Не удалось прочитать вкладку: {e}")

        threads_page = next(
            (page for page in pages if "threads.com" in page.url.lower()),
            None
        )

        if not threads_page:
            print("\nНе найдена вкладка Threads.")
            print("Открой https://www.threads.com/ в этом окне и запусти скрипт снова.")
            return

        print("\nПроверяем текст страницы Threads...")
        try:
            threads_page.wait_for_load_state("domcontentloaded", timeout=10000)
        except Exception:
            pass

        print("Заголовок:", threads_page.title())
        print("Адрес:", threads_page.url)

        body_text = threads_page.locator("body").inner_text(timeout=15000)
        print("\n--- ТЕКСТ СТРАНИЦЫ (первые 5000 символов) ---\n")
        print(body_text[:5000])
        print("\n--- КОНЕЦ ТЕКСТА ---")
        print("\nПроверка завершена. Браузер оставлен открытым.")

if __name__ == "__main__":
    main()
