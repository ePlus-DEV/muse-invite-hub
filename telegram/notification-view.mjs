import { tr } from "./i18n.mjs";

const escape = value => value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const site = "https://muse.eplus.dev";

export function notificationView(language,headline,items) {
  const visible=items.slice(0,12);
  const lines=[],keyboard=[];
  const details=escape(tr(language,"details"));
  for(const {code,detail} of visible) {
    const link='<a href="'+site+'/codes/'+code+'/">'+details+'</a>';
    lines.push("<code>"+code+"</code> · "+link+(detail?"\n"+escape(detail):""));
    if(lines.length%2===1)keyboard.push([]);
    keyboard.at(-1).push({text:tr(language,"copy",{code}),copy_text:{text:code}});
  }
  const more=items.length-visible.length;
  const footer='<a href="'+site+'/#codes">'+escape(tr(language,"browseAll"))+
    (more?' (+'+more+')':'')+'</a>';
  const title="<b>"+escape(headline)+"</b>";
  const note=escape(tr(language,"notifyDisclaimer"));
  return {
    text:[title,"",...lines,"",footer,"<i>"+note+"</i>"].join("\n"),
    reply_markup:{inline_keyboard:keyboard}
  };
}

export function notificationTransport(call) {
  const payload=(text,view)=>({
    text,parse_mode:"HTML",disable_web_page_preview:true,reply_markup:view.reply_markup
  });
  return {
    send:(chat_id,text,view)=>call("sendMessage",{chat_id,...payload(text,view)}),
    edit:(chat_id,message_id,text,view)=>call("editMessageText",{chat_id,message_id,...payload(text,view)})
  };
}
