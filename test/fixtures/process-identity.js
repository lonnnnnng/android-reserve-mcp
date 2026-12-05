export const ownedIdentity = (serial='owned', pid=42) => ({serial,pid,bootId:'00000000-0000-0000-0000-000000000001',starttime:'100',packageName:'dev.owned.app',cmdline:'dev.owned.app'});
export async function identityAdb(serial,args) {
 const text=args.join(' '),pid=Number(/\/proc\/(\d+)\//.exec(text)?.[1]);
 return {stdout:text.includes('boot_id')?ownedIdentity().bootId:text.includes('/cmdline')?'dev.owned.app\0':text.includes('/stat')?pid+' (owned) '+['S',...Array(18).fill('0'),'100'].join(' '):''};
}
