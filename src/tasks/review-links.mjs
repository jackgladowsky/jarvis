import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const markdown=unified().use(remarkParse).use(remarkGfm);
// Only provider viewUrl fields are destinations; subject/snippet/body text is not provenance.
export function collectViewUrls(data,allowed) {
  if(!data || typeof data!=='object') return;
  if(typeof data.viewUrl==='string') {
    try {
      const url=new URL(data.viewUrl);
      if(url.origin==='https://mail.google.com' && !url.username && !url.password) allowed.add(data.viewUrl);
    } catch { /* Malformed metadata is not an error for the review. */ }
  }
  for(const value of Object.values(data)) collectViewUrls(value,allowed);
}

// Parse the same link syntax as Chat (including bare URLs and reference links).
// Keep original Markdown for valid links; replace only the unverified link node.
export function keepReviewLinks(text,allowed) {
  const edits=[];
  function visit(node) {
    if(['link','definition','image'].includes(node.type) && !allowed.has(node.url)) {
      // Keep a simple human label if present, not another URL or active Markdown.
      const label=node.type==='link' && node.children.length===1 && node.children[0].value;
      const replacement=node.type==='definition'?'':typeof label==='string' && /^[\p{L}\p{N} _-]{1,100}$/u.test(label)?label:'(link omitted)';
      edits.push([node.position.start.offset,node.position.end.offset,replacement]);
    } else node.children?.forEach(visit);
  }
  visit(markdown.parse(text));
  for(const [start,end,replacement] of edits.reverse()) text=text.slice(0,start)+replacement+text.slice(end);
  return text.trim();
}
