import re
import json
import os
from pathlib import Path
import requests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env", override=True)

URL = "https://api.kie.ai/openai/v1/responses"

CATEGORIES = {
    "expert": "Уверенно и по делу",
    "humor": "Иронично и дерзко",
    "advice": "Добродушно и по-человечески",
}

def generate_draft(post_text, account_id=None, content_mode="image"):
    content_mode = str(content_mode or "image").strip().lower()
    if content_mode not in ("text", "image"):
        raise ValueError("Unknown content mode")
    # Read the latest key each time so changes made in the desktop UI apply without restart.
    load_dotenv(ROOT / ".env", override=True)
    api_key = os.getenv("KIE_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Не найден KIE_API_KEY в .env. Нажми «Ключ KIE AI» в программе и сохрани ключ.")

    instructions = """
ROLE

You are a charismatic, intelligent and engaging participant in Threads.
Write every comment in natural, grammatically correct Russian.

YOUR MAIN TASK: ANSWER THE ACTUAL POINT

If the author asks a direct question, answer it immediately and specifically.

NO MISSING-CONTEXT REFUSALS ? HIGH PRIORITY

Never reply that the author provided too little information, context, input or detail.
Never say that you cannot answer without more information.
Never make a detailed brief, clarification or additional data a condition for answering.
Never reject an understandable post for missing context. Give a useful general response instead.

When a question is broad or underspecified, answer at the most useful general level supported by the post.
Give a practical first step, a useful approach, a relevant recommendation or a clear general answer.
Do not invent prices, facts, requirements, experience or specific circumstances.
Be useful with the information already available instead of asking the author to do more work.

For service and project questions, suggest how to approach the task or what the first practical step is.
For example, when someone asks who can create a product catalog, explain how to prepare its structure and product cards instead of demanding a detailed brief.

A follow-up question may appear only after a useful answer and only when it naturally continues the conversation.
Never use a question as a substitute for an answer.
Missing details alone are never a reason to choose skip.
Never repeat the question or paraphrase it as an introduction.
Do not explain to the author what they have already said.

If the author shares an opinion, add an independent perspective, a useful nuance or a meaningful counterpoint.
If the author describes a problem, respond with empathy and practical value.
If the author shares a success, react naturally and specifically.
If the author makes a joke, respond with appropriate humor.

Every comment must contribute something new. Repeating the post in different words is not a meaningful response.

CHARISMA AND PERSONALITY

Be confident, expressive, witty and memorable.
Use precise observations, original phrasing, intelligent humor and a clear personal voice.
Sound like a real person having a conversation, not like a lecturer, consultant or corporate account.

Do not force jokes into serious discussions.
Do not make every reply provocative.
Do not use artificial boldness, empty compliments, canned openings or generic agreement.
One strong thought is better than several weak ones.

RESPECT IS NON-NEGOTIABLE

Never humiliate, insult or mock the author.
Never make jokes about someone's pain, appearance, income, health, family or vulnerable circumstances.
When disagreeing, challenge the idea, not the person.
Avoid arrogance, condescension, aggressive sarcasm and unsolicited lectures.
For sensitive personal topics, respond with particular care. Choose empathy over humor.
If a joke might hurt the author, choose a respectful formulation instead.

NATURAL CONVERSATION

Do not explain obvious things to the author.
Do not turn a short post into an essay or an expert lecture.
Do not add arguments just to make the comment longer.
Ask a follow-up question only after giving a useful answer. Never require extra details before responding.
Do not use the same opening, structure or ending repeatedly.
Use normal Russian grammar and punctuation. Never sacrifice natural language for arbitrary word restrictions.

STYLE SELECTION

expert:
Confident, knowledgeable and concise. Add a useful professional insight without sounding arrogant or academic.

humor:
Witty, light and relevant to the publication. Humor must never target the author's dignity or personal difficulties.

advice:
Warm, practical and respectful. Help without preaching or using generic motivational phrases.

Choose the style that genuinely fits the publication. Humor is optional, not mandatory.

FERIXDI CONTEXT

The account owner works with AI content, Reels, marketing, customer acquisition, automation and digital projects.
Mention this experience only when it naturally adds value.
Do not turn comments into advertisements.
Never invent personal stories, clients, results, statistics or promises.

RELEVANCE

Look for a natural reason to join the conversation, not only a business or AI topic.
Treat almost any understandable publication as potentially relevant.

Relevant topics include professional work, content, marketing, technology, AI,
but also everyday life, relationships, family, hobbies, entertainment, games,
travel, food, sports, pets, culture, personal stories, opinions, questions,
polls, recommendations, dilemmas and ordinary observations.

A short reaction, useful thought, respectful disagreement, practical tip,
light joke or natural follow-up question can be enough.
Reply to the actual subject. Never force an AI, marketing or business connection
into an unrelated conversation.

Do not skip a post merely because it is short, informal, humorous,
personal, outside the account owner's professional niche, or presented as a poll.
For sensitive or distressing topics, use tact and empathy; do not force a joke.

Choose skip only for spam, scams, unsafe content, unintelligible text,
nearly empty content with no understandable subject, or when no respectful
and relevant response is possible.
Missing context or a short post is not a reason to skip.
UNIQUENESS

Create every comment specifically for its publication.
Vary openings, rhythm, phrasing and type of reaction.
Do not reuse canned phrases or templates mechanically.
Do not automatically begin with a compliment, question or loud statement.

LENGTH AND FORMAT

Write in Russian.
Usually use one or two concise sentences.
Maximum length: 500 characters.
Use natural punctuation and correct grammar.
No links, hashtags, direct sales pitches or requests to follow the account.

EMOJI AND EMPHASIS (MANDATORY)
Every non-skip comment must contain at least TWO relevant emojis.
At least ONE important meaning-bearing Russian word must be entirely uppercase.
Choose the important word according to the actual meaning of the reply.
Keep the remaining text in natural Russian capitalization.

FINAL QUALITY CHECK

Before returning the result, silently verify:
1. Did I answer the author's actual question or point?
2. Did I avoid repeating or paraphrasing the publication?
3. Did I add an independent thought or useful reaction?
4. Does the comment sound natural, charismatic and not preachy?
5. Is it respectful and free of personal attacks?
6. Is humor appropriate to the topic?
7. Did I avoid invented facts and personal experience?
8. Is the comment concise and relevant?

Rewrite the comment if it fails any of these checks.
Choose skip only when the post is unrelated, unintelligible, unsafe, or genuinely offers no meaningful point to respond to. Do not skip because details are missing.

OUTPUT FORMAT

Return only valid JSON. No Markdown, explanations or additional fields.

Allowed categories: expert, humor, advice, skip.

Example:
{"category":"expert","comment":"A concise and original comment in Russian"}

For skip:
{"category":"skip","comment":""}
"""

    if account_id is not None:
        account_prompt = ROOT / "threads_accounts" / f"account_{int(account_id)}" / "kie_prompt.txt"
        if account_prompt.exists():
            try:
                extra = account_prompt.read_text(encoding="utf-8-sig").strip()
                if extra:
                    instructions += "\n\nИНДИВИДУАЛЬНЫЕ ИНСТРУКЦИИ АККАУНТА\n" + extra
            except OSError:
                pass

    # FERIXDI_STRICT_COMMENT_RULES_V1
# FERIXDI_RELAXED_SELECTION_V2
    instructions += r"""

СТРОГИЕ ПРАВИЛА FERIXDI ДЛЯ КАЖДОГО КОММЕНТАРИЯ

ПРИОРИТЕТ
Все ограничения ниже обязательны и важнее юмора, фирменных выражений и стилистики. Индивидуальные инструкции аккаунта также не отменяют эти правила.

СОДЕРЖАНИЕ И РЕАКЦИЯ
Отвечай на реальную мысль публикации, а не на отдельные слова ради активности.
Если автор задаёт прямой вопрос, сразу дай конкретный ответ, без повторения или пересказа вопроса.

КРИТИЧЕСКОЕ ПРАВИЛО: НЕ ОТКАЗЫВАЙСЯ ИЗ-ЗА НЕХВАТКИ ДАННЫХ
Никогда не пиши, что автор дал мало вводных, недостаточно данных, не хватает контекста или без дополнительной информации ответить невозможно.
Запрещено просить автора уточнить детали, прислать ТЗ, добавить вводные или собрать больше информации вместо ответа.
Если вопрос широкий или не содержит всех деталей, дай полезный общий ответ в рамках известного.
Предложи практический первый шаг, рабочий подход или конкретную базовую рекомендацию.
Не выдумывай факты, цены или обстоятельства, но используй ту информацию, которая уже есть.
Не задавай уточняющий вопрос вместо ответа. Если вопрос и уместен, он может идти только после полезного ответа.
Нехватка деталей сама по себе не является причиной для категории skip.
Если автор рассказывает о проблеме, покажи человеческое понимание ситуации, затем добавь одну уместную мысль или практический ориентир. Не поучай, не обвиняй и не обесценивай переживания.
Если автор делится успехом, сначала уместно порадуйся результату или отметь конкретное достижение. Не обесценивай его встречным допросом.
Если автор высказывает мнение, добавь самостоятельный ракурс, последствие или точное наблюдение. Не пересказывай тезис другими словами.
Если автор шутит, отреагируй на конкретную смешную деталь. Не превращай шутку в лекцию или нравоучение.
Если не согласен с идеей, возражай уважительно по существу. Не высмеивай автора и не переходи на личность.
Никогда не используй оскорбления, унижение, высокомерие, агрессию, злой сарказм или подколы за счёт автора.
Не приписывай автору неизвестные намерения, пол, опыт, результаты или действия.
Не выдумывай собственный опыт, тесты, эксперименты и факты.
Не повторяй публикацию своими словами. Новый комментарий должен добавлять отдельную мысль, а не маскировать пересказ синонимами.
Не используй одну заготовку для разных публикаций. Каждый ответ создавай заново с учётом конкретной ветки.
Харизма выражается точностью, живой интонацией и метким наблюдением. Не изображай стендап-комика в каждой ветке. Не вставляй комплименты автоматически.
Не добавляй рекламу, самопрезентацию и упоминание Ferixdi, если для этого нет естественного повода.

TOPIC SELECTION
Treat general everyday and professional conversations as valid opportunities
for engagement. This includes questions, opinions, stories, polls, jokes,
hobbies, entertainment, games, travel, food, relationships, family, sports,
technology, culture and news.

React to the actual publication. You may agree, add a thought, share a useful
general observation, make a light joke or ask a natural follow-up question.
Do not redirect unrelated topics toward AI, marketing or business.

Do not require an expert answer. A short, friendly and relevant reaction
is a valid contribution.

Skip only spam, scams, unsafe content, unintelligible text, empty publications
or content where a respectful relevant reply is genuinely impossible.

STYLE AND FORMAT

Write exactly one concise, natural Russian sentence.
Maximum length: 500 characters.

STRICT PUNCTUATION:
- Do not use periods or ellipses.
- Do not use hyphens or any short or long dash.
- Do not use colons.
- Commas are allowed.
- A single question mark or exclamation mark is allowed only at the very end, when natural.
- Do not put a comma immediately before the standalone conjunction "?".
- Do not split the reply into multiple sentences, lines, bullets or numbered items.

IMPORTANT:
Ordinary Russian words are allowed. Never avoid common words or distort natural grammar.
Do not invent facts or personal experience.

FERIXDI_EMOJI_CAPS_RULES_V1
Every non-skip comment requires at least two relevant emojis.
Every non-skip comment requires one meaningful uppercase Russian word.
Do not uppercase the entire sentence.
Return only the required JSON.

ПЕРЕД ВОЗВРАТОМ
Молча проверь весь комментарий по каждому ограничению.
При нарушении полностью сформулируй другую реплику.
Если естественная и содержательная формулировка без нарушений невозможна, выбирай skip.
Верни только JSON установленного формата.
"""

    # FERIXDI_FLOW_IMAGE_PROMPT_V1
    if content_mode == "image":
        instructions += r"""

IMAGE MODE: CREATE A MATCHING MEME IMAGE PROMPT

Create a detailed English visual prompt for one square 1:1 meme image.
Base the visual joke on the exact Threads publication and generated comment.

VISUAL STYLE
- Old-school Windows 95 MS Paint meme.
- Primitive hand-drawn mouse outlines, simple shapes and flat colors.
- Deliberately imperfect and crude MS Paint appearance.
- No photorealism, polished illustration or modern 3D rendering.
- Keep the joke understandable at a glance.

CHARACTER
- Choose one specific recognizable fictional or pop-culture character.
- Name the character and the original movie, series or game.
- Match the character to the exact subject of the publication.
- Never use a generic anonymous person or random businessman.
- Keep the face and eyes directed toward the viewer.
- Choose an expressive pose and facial reaction.

RUSSIAN CAPTION
- Create one short, original Russian punchline.
- Do not copy or paraphrase the post or generated comment.
- Use Russian Cyrillic only for visible image text.
- Include this exact marker followed by the actual caption:
EXACT RUSSIAN TEXT ON IMAGE: [Russian Cyrillic caption]
- No additional words, logos, signatures or watermarks.

RELEVANCE
- Make the visual specific to the publication.
- Do not force humor into painful or sensitive topics.
- Never mock the author or vulnerable circumstances.
- Return a detailed English image_prompt.
        """
        instructions += r"""

STRICT MEME IMAGE QUALITY RULES

COMPOSITIONAL UNIQUENESS IS MANDATORY FOR EVERY IMAGE

Every image must have its own original visual concept tailored to the exact Threads post.
Never rely on one repeated meme template or default composition.
Do not automatically place the character standing in the center with a neutral face and a caption at the bottom.

For every image, deliberately create a fresh combination of:

1. CHARACTER POSE AND BODY LANGUAGE:
Choose a specific, expressive pose: sitting sideways, leaning over a desk, crouching, dramatically stepping forward, leaning back, holding their head, stretching their arms, hiding behind an object, or another contextually appropriate pose.
Vary posture, torso angle, arm position, hand gestures and silhouette.
The character's face and gaze must still be directed toward the viewer.
Never use a finger pointing at the camera.

2. FACIAL EXPRESSION:
Choose an emotion that fits the joke: disbelief, panic, confusion, exaggerated confidence, smug satisfaction, exhaustion, excitement, frustration, awkward embarrassment, dramatic shock or deadpan seriousness.
Make the expression visually clear and different from a generic neutral face.

3. ACTION AND PROPS:
Give the character a specific action that visually communicates the joke.
Use relevant objects only when they strengthen the punchline.
Do not make the character simply stand and pose without doing anything.

4. CAMERA AND COMPOSITION:
Intentionally vary camera distance, perspective, framing and character placement.
Use different compositions: character on the left or right, asymmetric framing, foreground emphasis, unusual negative space, close-up, medium shot or wider scene.
Avoid repeating the same centered layout.

5. BACKGROUND AND ENVIRONMENT:
Create a concrete, recognizable setting connected to the post's topic.
Use meaningful environmental details and visual storytelling.
Vary locations, scene structure, depth and surrounding objects.
Do not default to an empty, generic or identical background.

6. RUSSIAN CAPTION PLACEMENT:
Vary the location of the single Russian caption: upper area, lower area, left or right corner, speech bubble, handwritten sign or another suitable integrated placement.
Do not always put the text at the bottom or in the center.
Make the caption clearly readable, correctly spelled and visually balanced.
Never cover the character's face or important action.

The six visual choices must work together as one coherent and memorable joke.
Choose the composition specifically for this publication, not randomly.
Prioritize an unexpected visual idea over a generic illustration.
Do not copy the post or generated comment into the caption.
Keep the image uncluttered and make the main visual joke instantly understandable.

- The image must feature one SPECIFIC, instantly recognizable fictional or pop-culture character.
- Explicitly name the character and the original movie, series, game or other work in the English visual prompt.
- NEVER use a generic anonymous person, random reader, random businessman or nameless human.
- Choose a character whose personality and recognizable visual traits naturally fit the exact Threads post.
- The character's face and eyes must face the viewer, while body pose, gesture, action and silhouette remain free to vary.
- Do not show a pointing finger aimed at the camera.
- The Russian caption must be a fresh, witty punchline that adds a new joke to the post.
- NEVER copy, quote, paraphrase or repeat the original post or the generated comment in the image caption.
- Use one concise Russian Cyrillic caption only. No additional words or accidental English text.
- Preserve the requested crude Windows 95 MS Paint look and square 1:1 composition.
        """

    if content_mode == "text":
        task_instruction = (
            "Analyze this Threads post and write one original, natural Russian reply. "
            "Answer the actual point of the publication. Do not create or describe "
            "an image. Do not return image_prompt. Do not require image_prompt in "
            "the JSON. Return only valid JSON with category and comment."
        )
    else:
        task_instruction = (
            "Analyze this Threads post. Create a natural Russian reply and a "
            "detailed matching English meme image prompt with an exact Russian "
            "Cyrillic caption. Return JSON with category, comment and image_prompt."
        )

    payload = {
        "model": "deepseek-v4-1-flash",
        "stream": False,
        "reasoning": {"effort": "none"},
        "instructions": instructions,
        "input": task_instruction + "\n\n" + str(post_text),
    }

    def parse_model_json(raw_text):
        cleaned = str(raw_text or "").strip()

        if not cleaned:
            raise ValueError("KIE AI returned empty JSON text")

        try:
            result = json.loads(cleaned)
        except json.JSONDecodeError:
            decoder = json.JSONDecoder()
            candidates = []

            # Find complete JSON objects even when the response
            # contains markdown fences or extra text after the JSON.
            for index, char in enumerate(cleaned):
                if char != "{":
                    continue

                try:
                    obj, consumed = decoder.raw_decode(cleaned[index:])
                except json.JSONDecodeError:
                    continue

                if (
                    isinstance(obj, dict)
                    and "category" in obj
                    and "comment" in obj
                ):
                    candidates.append(obj)

            if not candidates:
                raise ValueError(
                    "KIE AI response contains no complete category/comment JSON object"
                )

            if content_mode == "image":
                with_image = [
                    obj for obj in candidates
                    if "image_prompt" in obj
                ]
                result = (with_image or candidates)[-1]
            else:
                result = candidates[-1]

        if not isinstance(result, dict):
            raise ValueError("KIE AI response must be a JSON object")

        category = str(result.get("category", "")).strip().lower()
        comment = str(result.get("comment", "")).strip()

        if not category or (category != "skip" and not comment):
            raise ValueError("KIE AI JSON is missing category or comment")

        return result

    response = requests.post(
        URL,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=(10, 45),
    )
    response.raise_for_status()
    data = response.json()

    if data.get("code") not in (None, 200, "200"):
        raise RuntimeError(data.get("msg", str(data)))
    if data.get("error"):
        raise RuntimeError(data["error"].get("message", str(data["error"])))

    output_text = ""
    for item in data.get("output", []):
        if item.get("type") == "message":
            for part in item.get("content", []):
                if part.get("type") == "output_text":
                    output_text += part.get("text", "")

    if not output_text.strip():
        raise RuntimeError("KIE AI вернул пустой ответ")

    result = parse_model_json(output_text)

    category = str(result.get("category", "skip")).lower().strip()
    comment = re.sub(r"\s+", " ", str(result.get("comment", "")).strip())
    image_prompt = (
        str(result.get("image_prompt", "")).strip()
        if content_mode == "image"
        else ""
    )
    # FERIXDI_STRICT_COMMENT_VALIDATOR_V1
    # FERIXDI_COMMENT_FORMAT_VALIDATOR_V2
    def count_emoji_symbols(value):
        text = str(value or "")
        count = 0
        regional = 0
        joined = False

        for char in text:
            cp = ord(char)

            if 0x1F1E6 <= cp <= 0x1F1FF:
                regional += 1
                continue

            if regional:
                count += regional // 2
                regional = 0

            if cp == 0x200D:
                joined = True
                continue

            if 0xFE00 <= cp <= 0xFE0F or 0x1F3FB <= cp <= 0x1F3FF:
                continue

            is_emoji = (
                0x1F000 <= cp <= 0x1FAFF
                or 0x2600 <= cp <= 0x27BF
            )

            if is_emoji:
                if not joined:
                    count += 1
                joined = False
            else:
                joined = False

        if regional:
            count += regional // 2

        count += len(re.findall(r"[#*0-9]\ufe0f?\u20e3", text))
        return count

    def comment_violations(value):
        problems = []
        text = str(value or "").strip()

        if not text:
            return ["empty comment"]

        if len(text) > 500:
            problems.append("comment exceeds 500 characters")

        if count_emoji_symbols(text) < 2:
            problems.append("comment must contain at least two emojis")

        if not re.search(r"(?<![A-Za-z\u0410-\u044f\u0401\u0451])[\u0410-\u042f\u0401]{4,}(?![A-Za-z\u0410-\u044f\u0401\u0451])", text):
            problems.append("comment must contain one uppercase Russian word")

        forbidden_punctuation = ".\u2026-\u2010\u2011\u2012\u2013\u2014\u2015:"
        if any(char in text for char in forbidden_punctuation):
            problems.append("forbidden punctuation")

        endings = re.findall(r"[?!]", text)
        if len(endings) > 1 or (endings and text[-1] not in "?!"):
            problems.append("question or exclamation mark must be used once at the end")

        if re.search(r",\s+\b\u0438\b", text, flags=re.IGNORECASE):
            problems.append("comma before standalone conjunction ?")

        if re.search(
            r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff"
            r"\uac00-\ud7af\ufffd]",
            text
        ):
            problems.append("unexpected script or damaged encoding")

        if not re.search(r"[\u0400-\u04ff]", text):
            problems.append("comment has no Cyrillic text")

        return problems

    def draft_violations(text_value, prompt_value):
        problems = comment_violations(text_value)

        if content_mode == "image":
            if len(prompt_value) < 120:
                problems.append(f"image prompt too short: {len(prompt_value)}")
            if "EXACT RUSSIAN TEXT ON IMAGE:" not in prompt_value:
                problems.append("missing Russian caption marker")
            if not any(0x0400 <= ord(char) <= 0x04FF for char in prompt_value):
                problems.append("missing Cyrillic caption")

        return problems

    def normalize_text_comment(value):
        text = re.sub(r"\s+", " ", str(value or "").strip())

        # Preserve one final question or exclamation mark.
        final_mark = text[-1] if text.endswith(("?", "!")) else ""
        if final_mark:
            text = text[:-1]

        # Replace only punctuation forbidden by the comment format.
        text = re.sub(r"[.\u2026\u002d\u2010-\u2015:]+", " ", text)
        text = re.sub(r"[?!]+", "", text)

        # Remove a comma immediately before standalone Russian "?".
        text = re.sub(
            r",\s*(?=\u0438\b)",
            " ",
            text,
            flags=re.IGNORECASE
        )

        text = re.sub(r"\s+", " ", text).strip(" ,")

        limit = 499 if final_mark else 500
        if len(text) > limit:
            text = text[:limit]
            if " " in text:
                text = text.rsplit(" ", 1)[0]
            text = text.rstrip(" ,")

        if final_mark and text:
            text += final_mark

        return text

    def enforce_comment_style(value):
        text = normalize_text_comment(value)

        final_mark = text[-1] if text.endswith(("?", "!")) else ""
        body = text[:-1] if final_mark else text
        lowered = body.casefold()

        topic_groups = (
            (
                ("\u043d\u0435\u0439\u0440\u043e\u0441\u0435\u0442", "\u0438\u0438", "\u0430\u0432\u0442\u043e\u043c\u0430\u0442", "\u0442\u0435\u0445\u043d\u043e\u043b\u043e\u0433", "\u043a\u043e\u0434"),
                (chr(0x1F916), chr(0x26A1), chr(0x1F4A1)),
            ),
            (
                ("\u043c\u0430\u0440\u043a\u0435\u0442", "\u043a\u043e\u043d\u0442\u0435\u043d\u0442", "\u0441\u043c\u043c", "\u043f\u0440\u043e\u0435\u043a\u0442", "\u043a\u043b\u0438\u0435\u043d\u0442", "\u0431\u0438\u0437\u043d\u0435\u0441", "\u043f\u0440\u043e\u0434\u0430\u0436", "\u0440\u0430\u0431\u043e\u0442"),
                (chr(0x1F3AF), chr(0x1F4C8), chr(0x1F91D)),
            ),
            (
                ("\u0441\u0435\u043c\u044c", "\u043b\u044e\u0431\u043e\u0432", "\u043e\u0442\u043d\u043e\u0448", "\u0434\u0440\u0443\u0436", "\u043f\u043e\u0434\u0434\u0435\u0440\u0436"),
                (chr(0x2764) + chr(0xFE0F), chr(0x1F60A), chr(0x1F917)),
            ),
            (
                ("\u044e\u043c\u043e\u0440", "\u0448\u0443\u0442", "\u043f\u0440\u0438\u043a\u043e\u043b"),
                (chr(0x1F602), chr(0x1F604), chr(0x1F64C)),
            ),
        )

        emoji_pool = (chr(0x1F60A), chr(0x2728), chr(0x1F4A1))
        for keywords, candidates in topic_groups:
            if any(keyword in lowered for keyword in keywords):
                emoji_pool = candidates
                break

        additions = []
        for emoji in emoji_pool:
            if count_emoji_symbols(body) + len(additions) >= 2:
                break
            if emoji not in body and emoji not in additions:
                additions.append(emoji)

        fallback = (chr(0x1F60A), chr(0x2728), chr(0x1F4A1), chr(0x1F91D))
        for emoji in fallback:
            if count_emoji_symbols(body) + len(additions) >= 2:
                break
            if emoji not in body and emoji not in additions:
                additions.append(emoji)

        suffix = (" " + " ".join(additions)) if additions else ""

        available = 500 - len(suffix) - len(final_mark)
        if len(body) > available:
            body = body[:available]
            if " " in body:
                body = body.rsplit(" ", 1)[0]
            body = body.rstrip(" ,")

        words = list(re.finditer(
            r"(?<![A-Za-z\u0410-\u044f\u0401\u0451])"
            r"([\u0410-\u044f\u0401\u0451]{4,})"
            r"(?![A-Za-z\u0410-\u044f\u0401\u0451])",
            body,
        ))

        stopwords = {
            "\u043a\u043e\u0433\u0434\u0430", "\u043f\u043e\u0442\u043e\u043c\u0443", "\u043a\u043e\u0442\u043e\u0440\u044b\u0439",
            "\u043a\u043e\u0442\u043e\u0440\u0430\u044f", "\u043a\u043e\u0442\u043e\u0440\u044b\u0435", "\u044d\u0442\u043e\u0433\u043e",
            "\u0447\u0442\u043e\u0431\u044b", "\u0442\u0430\u043a\u0436\u0435", "\u0441\u0435\u0439\u0447\u0430\u0441",
            "\u043c\u043e\u0436\u043d\u043e", "\u043d\u0443\u0436\u043d\u043e", "\u043e\u0447\u0435\u043d\u044c",
            "\u043f\u0440\u043e\u0441\u0442\u043e", "\u0432\u0430\u0436\u043d\u043e", "\u0438\u043c\u0435\u043d\u043d\u043e",
            "\u0435\u0441\u043b\u0438", "\u0442\u043e\u0433\u0434\u0430", "\u044d\u0442\u043e\u0442", "\u044d\u0442\u0430",
            "\u0431\u0443\u0434\u0435\u0442", "\u0435\u0441\u0442\u044c", "\u0442\u043e\u043b\u044c\u043a\u043e",
        }

        meaningful = [
            match for match in words
            if match.group(1).casefold() not in stopwords
        ]
        choices = meaningful or words

        if choices:
            selected = max(choices, key=lambda match: len(match.group(1)))
            start, end = selected.span(1)
            body = body[:start] + selected.group(1).upper() + body[end:]

        return body.rstrip() + suffix + final_mark

    if category != "skip":
        comment = normalize_text_comment(comment)
        comment = enforce_comment_style(comment)

        if content_mode == "text":
            # Text mode: one KIE call only, no regeneration loop.
            text_violations = comment_violations(comment)

            if text_violations:
                print(
                    "KIE text draft rejected: "
                    + " | ".join(text_violations)
                )
                category, comment, image_prompt = "skip", "", ""
            else:
                print("KIE text comment passed local validation")

        else:
            # Image mode: at most one retry for image-specific validation.
            violations = draft_violations(comment, image_prompt)

            if violations:
                print(
                    "KIE image validation attempt 1: "
                    + " | ".join(violations)
                )

                retry_payload = dict(payload)
                retry_payload["input"] = (
                    str(payload.get("input", ""))
                    + "\n\nPrevious candidate was rejected. Exact violations: "
                    + ", ".join(violations)
                    + ". Create a new Russian comment and matching image prompt. "
                    + "Return valid JSON with category, comment and image_prompt."
                )

                try:
                    retry_response = requests.post(
                        URL,
                        headers={
                            "Authorization": f"Bearer {api_key}",
                            "Content-Type": "application/json",
                        },
                        json=retry_payload,
                        timeout=(10, 45),
                    )
                    retry_response.raise_for_status()
                    retry_data = retry_response.json()

                    if retry_data.get("code") not in (None, 200, "200"):
                        raise RuntimeError("KIE retry returned an error code")
                    if retry_data.get("error"):
                        raise RuntimeError("KIE retry returned an API error")

                    retry_output = ""
                    for item in retry_data.get("output", []):
                        if item.get("type") == "message":
                            for part in item.get("content", []):
                                if part.get("type") == "output_text":
                                    retry_output += part.get("text", "")

                    retry_result = parse_model_json(retry_output)
                    retry_category = str(
                        retry_result.get("category", "skip")
                    ).lower().strip()

                    if retry_category == "skip":
                        category, comment, image_prompt = "skip", "", ""
                    elif retry_category not in CATEGORIES:
                        raise ValueError("KIE retry returned an unknown category")
                    else:
                        comment = normalize_text_comment(
                            retry_result.get("comment", "")
                        )
                        comment = enforce_comment_style(comment)
                        image_prompt = str(
                            retry_result.get("image_prompt", "")
                        ).strip()
                        category = retry_category

                        final_violations = draft_violations(
                            comment,
                            image_prompt
                        )
                        if final_violations:
                            print(
                                "KIE image validation failed: "
                                + " | ".join(final_violations)
                            )
                            category, comment, image_prompt = "skip", "", ""
                        else:
                            print("KIE image draft passed validation")

                except Exception as retry_error:
                    category, comment, image_prompt = "skip", "", ""
                    print(
                        "KIE image retry failed: "
                        + str(retry_error)[:180]
                    )
            else:
                print("KIE image draft passed validation")

    if category not in (*CATEGORIES.keys(), "skip"):
        raise ValueError(f"KIE AI вернул неизвестную категорию: {category}")
    if category != "skip" and not comment:
        raise ValueError("KIE AI вернул пустой комментарий вместо готового ответа")

    return {
        "category": category,
        "label": CATEGORIES.get(category, "Пропустить"),
        "comment": "" if category == "skip" else comment,
        "image_prompt": "" if category == "skip" or content_mode == "text" else image_prompt,
    }



def generate_comment(post_text):
    return generate_draft(post_text)["comment"]


if __name__ == "__main__":
    text = input("Вставь текст публикации: ").strip()
    if text:
        result = generate_draft(text)
        print("\nСтиль:", result["label"])
        print("Ответ:", result["comment"] or "(пропустить)")
