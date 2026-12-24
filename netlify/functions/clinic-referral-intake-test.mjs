import {createHandler} from "./clinic-referral-intake.mjs";
const handler=createHandler({test:true});
export default (req,context)=>context?.deploy?.context==="deploy-preview"?handler(req,context):new Response("Test only",{status:404});
