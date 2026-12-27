export const SOURCE = `== Head ==
Text with [[A|label]].

{| class="wikitable"
| a || b
|}
`;

export const EXTRA_CONTENT = `
<div class="optional-paragraphs"><p>First<p>Second</div>
<ul class="optional-list"><li>Outer<ul><li>Inner one<li>Inner two</ul><li>Last</ul>
<table class="optional-table"><tr><th>One<th>Two<tr><td>First<td>Second</table>
<table class="optional-table-lines"><tr><td>First
Middle
Last</table>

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

=== Empty references ===

<references/>

Text after empty references
`;
