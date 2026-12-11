import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { employeeProfile } from './feishu.js';

const execute = promisify(execFile);
const env = {
  ...process.env,
  LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
  LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
};
const scopes = 'contact:user.base:readonly contact:user.employee:readonly contact:user.phone:readonly';

export async function localFeishu(emailDomain) {
  let profileName = process.env.FEISHU_CLI_PROFILE;
  async function cli(args, timeout = 12_000) {
    const prefix = profileName ? ['--profile', profileName] : [];
    try {
      const { stdout } = await execute('lark-cli', [...prefix, ...args], {
        env, timeout, maxBuffer: 512 * 1024
      });
      return JSON.parse(stdout);
    } catch (error) {
      if (error.killed) return { pending: true };
      throw new Error('飞书 CLI 暂时无法完成操作，请重试。');
    }
  }

  if (!profileName) profileName = (await cli(['whoami'])).profile;
  const status = await cli(['auth', 'status', '--verify', '--json']);
  const user = status.identities?.user;
  if (status.brand !== 'feishu' || !user?.verified || !/^ou_[\w-]{8,128}$/.test(user.openId)) {
    throw new Error('本地试用需要一个已登录的公司飞书 CLI 账号。');
  }
  const owner = user.openId;

  return {
    owner,
    async authorize() {
      const result = await cli(['auth', 'login', '--scope', scopes, '--no-wait', '--json']);
      const url = new URL(result.verification_url);
      if (url.origin !== 'https://accounts.feishu.cn' || !result.device_code ||
        !Number.isFinite(result.expires_in)) throw new Error('飞书未返回有效的授权信息。');
      return {
        url: result.verification_url, code: result.device_code,
        expires: Date.now() + Math.min(600, result.expires_in) * 1000
      };
    },

    async complete(code) {
      const result = await cli(['auth', 'login', '--device-code', code, '--json'], 15_000);
      if (result.pending) return false;
      if (result.event !== 'authorization_complete' || result.user_open_id !== owner) {
        throw new Error('请使用这台电脑上已登录的同一个公司飞书账号。');
      }
      return true;
    },

    async profile(id) {
      if (id !== owner) return null;
      const login = await cli(['contact', '+get-user', '--as', 'user']);
      const basic = login.data?.user ?? login.data;
      if (!login.ok || basic?.open_id !== owner) return null;
      const result = await cli(['api', 'GET', '/open-apis/contact/v3/users/' + owner,
        '--params', '{"user_id_type":"open_id"}', '--as', 'user']);
      if (!result.ok || !result.data?.user) throw new Error('飞书通讯录暂时无法读取。');
      return employeeProfile(owner, [result.data.user], basic, emailDomain);
    }
  };
}
