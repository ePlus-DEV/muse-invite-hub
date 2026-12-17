import { tr } from "./i18n.mjs";

const escape = value => value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const site = "https://muse.eplus.dev";
const link = code => '<a href="'+site+'/codes/'+code+'/">'+code+'</a>';

export function notificationView(language,headline,items) {
  const rows=[],lines=[];
  const visible=items.slice(0,12);
  const quota=visible.some(item=>item.detail);
  const width=quota?1:3;
  for(let i=0;i<visible.length;i+=width) {
    const group=visible.slice(i,i+width);
    const cells=group.map(item=>link(item.code));
    if(quota)cells.push(escape(group[0].detail||"—"));
    lines.push(cells.join("   ·   "));
    while(cells.length<width)cells.push(" ");
    rows.push("<tr>"+cells.map(cell=>"<td>"+cell+"</td>").join("")+"</tr>");
  }
  const more=items.length-visible.length;
  const footer='<a href="'+site+'/#codes">'+escape(tr(language,"browseAll"))+
    (more?' (+'+more+')':'')+'</a>';
  const title="<b>"+escape(headline)+"</b>";
  const note=escape(tr(language,"notifyDisclaimer"));
  return {
    html:"<p>"+title+"</p><table>"+rows.join("")+"</table><p>"+footer+"</p><p><i>"+note+"</i></p>",
    text:[title,"",...lines,"",footer,"<i>"+note+"</i>"].join("\n")
  };
}

export function notificationTransport(call) {
  async function deliver(chat_id, message_id, view) {
    const editing=message_id!==undefined;
    const target=editing?{chat_id,message_id}:{chat_id};
    try {
      return await call(editing?"editMessageText":"sendRichMessage",{
        ...target,rich_message:{html:view.html}
      });
    } catch(error) {
      // Only retry an explicit rejection. A timeout can mean Telegram already sent it.
      if(![400,404].includes(error.status) ||
         /not modified|chat not found|message to edit not found|message can't be edited/i.test(error.message))throw error;
      return call(editing?"editMessageText":"sendMessage",{
        ...target,text:view.text,parse_mode:"HTML",disable_web_page_preview:true
      });
    }
  }
  return {
    send:(id,_text,view)=>deliver(id,undefined,view),
    edit:(id,messageId,_text,view)=>deliver(id,messageId,view)
  };
}
