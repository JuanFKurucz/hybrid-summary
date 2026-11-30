import { expect, it } from "vitest";
import { Masker, maskPatterns } from "./patterns";

function run(text: string) {
  const masker = new Masker();
  return { text: maskPatterns(text, masker), counts: masker.counts() };
}

it("masks emails, phones, URLs and ID-like numbers", () => {
  const { text, counts } = run(
    "Write to sam@example.test or call +1 555 010 4477. See https://example.test/a?b=1 and www.example.test. SSN 123-45-6789, ref 4829105736.",
  );
  expect(text).toBe(
    "Write to [EMAIL_1] or call [PHONE_1]. See [URL_1] and [URL_2]. SSN [ID_1], ref [ID_2].",
  );
  expect(counts).toEqual({ EMAIL: 1, PHONE: 1, URL: 2, ID: 2 });
});

it("masks IP addresses, card-like numbers and dates", () => {
  const { text } = run(
    "Host 192.168.10.4 paid with 4111 1111 1111 1111 on 2024-03-12 and 3 March 2025.",
  );
  expect(text).toBe("Host [IP_1] paid with [CARD_1] on [DATE_1] and [DATE_2].");
});

it("gives the same value the same mask, however it is written", () => {
  const { text, counts } = run(
    "A@Example.test, b@example.test, a@example.TEST. Call 555-010-9999 or 555 010 9999.",
  );
  expect(text).toBe(
    "[EMAIL_1], [EMAIL_2], [EMAIL_1]. Call [PHONE_1] or [PHONE_1].",
  );
  expect(counts).toEqual({ EMAIL: 3, PHONE: 2 });
});

it("leaves ordinary numbers and existing masks alone", () => {
  const input =
    "There were 12 items, 3.5 kg, in 2024, costing 1,250 [EMAIL_9].";
  expect(run(input).text).toBe(input);
});

it("does not take a number above 255 for an IP address", () => {
  expect(run("Code 999.1.1.1 here").text).toBe("Code 999.1.1.1 here");
});

it("keeps trailing punctuation outside a masked link", () => {
  expect(run("Visit https://example.test/page.").text).toBe("Visit [URL_1].");
});
