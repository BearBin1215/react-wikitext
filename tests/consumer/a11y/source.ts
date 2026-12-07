export const ARTICLE = `Lead paragraph with [[Internal page|internal label]] and [https://example.com external link].

== Alpha ==
Text under alpha with a footnote<ref name="a">First note</ref>.

=== Nested ===
More text with reuse<ref name="a" /> and an image [[File:Local.svg|thumb|Local caption]].

A missing image [[File:Missing.png|thumb|Missing caption]] stays a placeholder.

== Beta ==
{| class="wikitable"
|+ Caption
! Header !! Second
|-
| one || two
|}

== Nested table ==
{|
| outer
| {| inner |}
|}

== Unsupported ==
<custom>kept as a source card</custom>

== References ==
<references/>
Second batch with another named note<ref name="a" dir="RTL">Second batch note</ref>
and reuse<ref name="a"/>.
<references responsive="0"/>
An empty reference<ref/> and a missing named note<ref name="missing"/>.
<references/>

[[Category:Demo]]
`;
