import { expect, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { verifyPromotionPackage } from "../src/tools/deck-promotion-package";
import type { DeckDoc } from "../../web/src/types/deck";

test("postflight checks native photo links, source notes and editable text in the delivered package", () => {
  const deck = { slides: [{ promotionDesign: { materialId: "mat_gate" } }] } as DeckDoc;
  const parts = {
    "ppt/presentation.xml": strToU8('<p:sldIdLst><p:sldId id="1" r:id="rId1"/></p:sldIdLst>'),
    "ppt/slides/slide1.xml": strToU8('<a:t>校园</a:t><p:pic><a:blip r:embed="rId2"/><a:srcRect l="1"/></p:pic>'),
    "ppt/slides/_rels/slide1.xml.rels": strToU8('<Relationship Id="rId2" Target="../media/cover.jpeg"/>'),
    "ppt/media/cover.jpeg": new Uint8Array([255, 216, 255, 217]),
    "ppt/notesSlides/notesSlide1.xml": strToU8("<a:t>https://example.org/gate</a:t>"),
  };
  expect(() => verifyPromotionPackage(zipSync(parts), deck)).not.toThrow();
  expect(() => verifyPromotionPackage(zipSync({ ...parts, "ppt/slides/_rels/slide1.xml.rels": strToU8("") }), deck)).toThrow("主图");
  expect(() => verifyPromotionPackage(zipSync({ ...parts, "ppt/notesSlides/notesSlide1.xml": strToU8("") }), deck)).toThrow("来源");
  expect(() => verifyPromotionPackage(zipSync({ ...parts, "ppt/slides/slide1.xml": strToU8("<p:pic/>") }), deck)).toThrow("可编辑文字");
});
