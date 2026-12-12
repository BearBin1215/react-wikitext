// oxlint-disable-next-line import/no-unassigned-import -- declare layers before their stylesheets
import "../layer-order.css";
// oxlint-disable-next-line import/no-unassigned-import -- webpack layered CSS entry
import "../layers.css";
import { mountStylesFixture } from "../styles-fixture.mjs";

mountStylesFixture("wikitext-theme");
