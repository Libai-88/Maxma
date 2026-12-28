// PPT Master native export postflight adapted to Maxma's PPTX package.
// See web/src/lib/deckVisualReview.PPT-Master.LICENSE.
import { strFromU8, unzipSync } from "fflate";
import type { DeckDoc } from "../../../web/src/types/deck";

export function verifyPromotionPackage(bytes: Uint8Array, deck: DeckDoc): void {
  const parts = new Set<string>();
  const xml = unzipSync(bytes, { filter: ({ name }) => {
    parts.add(name);
    return /^ppt\/(?:presentation\.xml|slides\/(?:slide\d+\.xml|_rels\/slide\d+\.xml\.rels)|notesSlides\/notesSlide\d+\.xml)$/.test(name);
  } });
  const read = (name: string) => xml[name] ? strFromU8(xml[name]!) : "";
  const presentation = read("ppt/presentation.xml");
  if ((presentation.match(/<p:sldId\s/g) ?? []).length !== deck.slides.length) {
    throw new Error("PPTX 页数与验收文稿不一致");
  }
  for (const [index, slide] of deck.slides.entries()) {
    if (slide.hidden) continue;
    const page = index + 1;
    const slideXml = read("ppt/slides/slide" + page + ".xml");
    const rels = read("ppt/slides/_rels/slide" + page + ".xml.rels");
    if (!/<a:t>[^<]+<\/a:t>/.test(slideXml)) throw new Error("PPTX 第 " + page + " 页缺少可编辑文字");
    if (!slide.promotionDesign?.materialId) continue;
    const pictures = [...slideXml.matchAll(/<p:pic>([\s\S]*?)<\/p:pic>/g)];
    const links = new Map([...rels.matchAll(/<Relationship\s+[^>]*\bId="([^"]+)"[^>]*\bTarget="\.\.\/media\/([^"]+)"/g)]
      .map((match) => [match[1], match[2]]));
    const hasNativeCrop = pictures.some(([, picture]) => {
      const id = /<a:blip\b[^>]*\br:embed="([^"]+)"/.exec(picture!)?.[1];
      return id && parts.has("ppt/media/" + links.get(id)) && /<a:srcRect\b/.test(picture!);
    });
    if (!hasNativeCrop || !/https?:\/\//.test(read("ppt/notesSlides/notesSlide" + page + ".xml"))) {
      throw new Error("PPTX 第 " + page + " 页缺少可裁切主图、图片关系或来源备注");
    }
  }
}
