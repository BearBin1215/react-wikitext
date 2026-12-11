/** 页面解析与预准备快照共用，验证省略结束标签时的真实 DOM 层级。 */
export const OPTIONAL_HTML_SOURCE = `
<div class="optional-paragraphs"><p>First<p>Second</div>
<ul class="optional-list"><li>Outer<ul><li>Inner one<li>Inner two</ul><li>Last</ul>
<table class="optional-table"><tr><th>One<th>Two<tr><td>First<td>Second</table>
<table class="optional-table-lines"><tr><td>First
Middle
Last</table>
`;
