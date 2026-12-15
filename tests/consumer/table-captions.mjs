export const TABLE_CAPTIONS_SOURCE = `
:: {| class=caption-order
|- class=caption-before
| Before<ref group=caption name=before>Before source</ref> [https://example.org/before]
|+ Caption
* Caption item<ref group=caption>Caption source</ref> [https://example.org/caption]
| After<ref group=caption name=before/> [https://example.org/after]
|+ Second caption<ref group=caption>Second caption source</ref>
| Tail


|}
<references group=caption/>
`;
