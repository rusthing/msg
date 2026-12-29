/**
 * # 渠道类型 → 配置字段
 *
 * `msg_channel.options` 是按渠道类型自定义的 JSON，后端每种渠道用各自的
 * `Deserialize` 结构解析。这里把同一套字段声明成表单 schema，控制台按
 * `channelType` 渲染图形化表单，不再让运营手写 JSON。
 *
 * 约定：
 * - `key` 必须是后端 `options` 里的 camelCase 字段名（与各 sender 的
 *   `#[serde(rename_all = "camelCase")]` 一致）；
 * - 字段全部可选，留空表示「用后端默认值」，所以表单只写用户改过的键；
 * - 未登记的类型（运营自己加的 `channel_type`）没有 schema，回退到原始 JSON
 *   编辑器：后端没有发送器时投递会报「渠道未实现」，前端不拦着配置。
 */

export type ChannelOptionKind =
  | 'text'
  | 'secret'
  | 'number'
  | 'bool'
  | 'select'
  | 'textarea'
  | 'json';

export interface ChannelOptionField {
  /** options JSON 里的键（camelCase） */
  key: string;
  label: string;
  kind: ChannelOptionKind;
  /** 占位符（一般是后端的默认值） */
  placeholder?: string;
  /** 字段说明 */
  tip?: string;
  /** 多行文本行数 */
  rows?: number;
  /** 数字范围 */
  min?: number;
  max?: number;
  /** 下拉选项（`kind = select` 时必填） */
  options?: { label: string; value: string }[];
  /** 仅在选中所列短信平台时显示；缺省表示所有平台通用 */
  showFor?: string[];
  /** 该平台下必填（与后端 provider.validate 一致，仅用于表单标注，不代替后端校验） */
  required?: boolean;
}

export interface ChannelOptionSchema {
  type: string;
  label: string;
  desc: string;
  fields: ChannelOptionField[];
}

/** 短信平台（与后端 `SmsProvider` 枚举编码一致） */
export const SMS_PROVIDERS: { label: string; value: string }[] = [
  { label: '阿里云', value: 'aliyun' },
  { label: '腾讯云', value: 'tencent' },
  { label: '华为云', value: 'huawei' },
  { label: '火山引擎', value: 'volcengine' },
  { label: '云片', value: 'yunpian' },
  { label: '自定义 HTTP 网关', value: 'generic' },
];

/** 内置渠道类型（与后端 `ChannelCode` 一致） */
export const CHANNEL_TYPES: { label: string; value: string }[] = [
  { label: 'websocket（大屏长连接）', value: 'websocket' },
  { label: 'nats（Core NATS 主题）', value: 'nats' },
  { label: 'sms（短信网关）', value: 'sms' },
  { label: 'email（SMTP 邮件）', value: 'email' },
];

const WEBSOCKET: ChannelOptionSchema = {
  type: 'websocket',
  label: 'websocket',
  desc: '大屏长连接：握手令牌在这里配，报文结构看「载荷模板」；服务哪个目标类别由「目标类别-渠道绑定」决定，这里不重复配',
  fields: [
    {
      key: 'token',
      label: '握手令牌',
      kind: 'secret',
      placeholder: '留空表示不校验（联调用）',
      tip: '大屏建立长连接时要带上这个令牌；令牌只对绑定了这条渠道的目标类别生效。另一套业务的大屏应另建目标类别，并单独绑一条渠道',
    },
  ],
};

const NATS: ChannelOptionSchema = {
  type: 'nats',
  label: 'nats',
  desc: '把投递任务发到一条 Core NATS 主题，报文帧由「载荷模板」决定，本发送器不认识任何业务协议',
  fields: [
    {
      key: 'subject',
      label: 'NATS 主题',
      kind: 'text',
      placeholder: 'dtw.card.callback',
      tip: '必填。主题与报文帧由订阅方（如 dtw）注册这条渠道时写入；留空时这条渠道的每次投递都会判失败',
    },
  ],
};

const SMS: ChannelOptionSchema = {
  type: 'sms',
  label: 'sms',
  desc: '按平台驱动逐条发送：先选短信平台，再填该平台的鉴权与模板；签名、密钥只在表单里掩码展示，落库为 options 明文',
  fields: [
    {
      key: 'provider',
      required: true,
      label: '短信平台',
      kind: 'select',
      options: SMS_PROVIDERS,
      placeholder: '选择短信平台',
      tip: '决定走哪一套签名与报文协议；切换平台后下方表单会换成对应字段',
    },

    // 阿里云
    {
      key: 'accessKeyId',
      required: true,
      label: 'AccessKey ID',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: 'LTAI5t…',
    },
    {
      key: 'accessKeySecret',
      required: true,
      label: 'AccessKey Secret',
      kind: 'secret',
      showFor: ['aliyun'],
    },
    {
      key: 'signName',
      required: true,
      label: '短信签名 SignName',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: '【XX系统】',
    },
    {
      key: 'templateCode',
      required: true,
      label: '模板编号 TemplateCode',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: 'SMS_123456',
    },
    {
      key: 'endTemplateCode',
      label: '结束通知模板编号 EndTemplateCode',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: '可选，留空沿用主模板编号',
      tip: '报警标题以「（已恢复）」或「（巡检终止）」结尾的结束通知改走该模板；用于恢复/结束类短信不能套用触发文案（如「请及时处理」）的场景。模板变量仍按上面的模板变量映射渲染',
    },
    {
      key: 'regionId',
      label: '地域 RegionId',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: '留空取默认',
    },
    {
      key: 'outId',
      label: '外部流水号 OutId',
      kind: 'text',
      showFor: ['aliyun'],
      placeholder: '可选，平台回执对账用',
    },

    // 腾讯云
    {
      key: 'secretId',
      required: true,
      label: 'SecretId',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: 'AKID…',
    },
    {
      key: 'secretKey',
      required: true,
      label: 'SecretKey',
      kind: 'secret',
      showFor: ['tencent'],
    },
    {
      key: 'sdkAppId',
      required: true,
      label: 'SdkAppId',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: '1400xxxxxx',
    },
    {
      key: 'signName',
      required: true,
      label: '短信签名 SignName',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: '【XX系统】',
    },
    {
      key: 'templateId',
      required: true,
      label: '模板编号 TemplateId',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: '123456',
    },
    {
      key: 'region',
      label: '地域 Region',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: '可选，留空取默认',
    },
    {
      key: 'sessionContext',
      label: '会话上下文 SessionContext',
      kind: 'text',
      showFor: ['tencent'],
      placeholder: '可选',
    },

    // 华为云
    {
      key: 'appKey',
      required: true,
      label: 'AppKey',
      kind: 'text',
      showFor: ['huawei'],
    },
    {
      key: 'appSecret',
      required: true,
      label: 'AppSecret',
      kind: 'secret',
      showFor: ['huawei'],
    },
    {
      key: 'sender',
      required: true,
      label: '通道号 sender（from）',
      kind: 'text',
      showFor: ['huawei'],
      placeholder: '1069xxxx',
    },
    {
      key: 'signature',
      required: true,
      label: '短信签名 signature',
      kind: 'text',
      showFor: ['huawei'],
      placeholder: '【XX系统】',
    },
    {
      key: 'templateId',
      required: true,
      label: '模板编号 templateId',
      kind: 'text',
      showFor: ['huawei'],
      placeholder: '123456',
    },
    {
      key: 'endpoint',
      label: '接入地址 endpoint',
      kind: 'text',
      showFor: ['huawei'],
      placeholder: '可选，留空取默认地域',
    },
    {
      key: 'statusCallback',
      label: '状态回调地址',
      kind: 'text',
      showFor: ['huawei'],
      placeholder: '可选',
    },

    // 火山引擎
    {
      key: 'accessKey',
      required: true,
      label: 'AccessKey',
      kind: 'text',
      showFor: ['volcengine'],
    },
    {
      key: 'secretKey',
      required: true,
      label: 'SecretKey',
      kind: 'secret',
      showFor: ['volcengine'],
    },
    {
      key: 'smsAccount',
      required: true,
      label: '短信签名通道号 SmsAccount',
      kind: 'text',
      showFor: ['volcengine'],
    },
    {
      key: 'sign',
      required: true,
      label: '短信签名 Sign',
      kind: 'text',
      showFor: ['volcengine'],
      placeholder: '【XX系统】',
    },
    {
      key: 'templateId',
      required: true,
      label: '模板编号 TemplateID',
      kind: 'text',
      showFor: ['volcengine'],
    },
    {
      key: 'region',
      label: '地域 Region',
      kind: 'text',
      showFor: ['volcengine'],
      placeholder: '可选，默认 cn-north-1',
    },
    {
      key: 'callbackUrl',
      label: '回执回调地址',
      kind: 'text',
      showFor: ['volcengine'],
      placeholder: '可选',
    },

    // 云片
    {
      key: 'apikey',
      required: true,
      label: 'APIKey',
      kind: 'secret',
      showFor: ['yunpian'],
    },
    {
      key: 'sign',
      label: '短信签名 sign',
      kind: 'text',
      showFor: ['yunpian'],
      placeholder: '【XX系统】',
      tip: '纯文本短信自动前置；模板短信以平台模板里的签名为准',
    },
    {
      key: 'tplId',
      label: '模板编号 tplId',
      kind: 'text',
      showFor: ['yunpian'],
      placeholder: '与纯文本二选一',
    },
    {
      key: 'tplValue',
      label: '模板变量 tplValue',
      kind: 'textarea',
      rows: 2,
      showFor: ['yunpian'],
      placeholder: '#code#=1234&#name#=XX',
      tip: '模板短信用；键值对形式，与纯文本二选一',
    },
    {
      key: 'text',
      label: '纯文本内容',
      kind: 'textarea',
      rows: 2,
      showFor: ['yunpian'],
      placeholder: '与模板编号二选一；签名自动前置',
    },
    {
      key: 'notifyUrl',
      label: '状态回调地址',
      kind: 'text',
      showFor: ['yunpian'],
      placeholder: '可选',
    },
    {
      key: 'endpoint',
      label: '接入地址 endpoint',
      kind: 'text',
      showFor: ['yunpian'],
      placeholder: '可选，留空取默认',
    },

    // 自定义 HTTP 网关
    {
      key: 'sign',
      label: '短信签名 sign',
      kind: 'text',
      showFor: ['generic'],
      placeholder: '【XX系统】',
      tip: '默认报文里的 sign 字段与请求体模板的 {{sign}} 变量都取它',
    },
    {
      key: 'gatewayUrl',
      required: true,
      label: '网关地址',
      kind: 'text',
      showFor: ['generic'],
      placeholder: 'http://sms-gw:8080/api/send',
      tip: '必填，留空时这条渠道的每次投递都会判失败',
    },
    {
      key: 'method',
      label: 'HTTP 方法',
      kind: 'select',
      showFor: ['generic'],
      options: [
        { label: 'POST', value: 'POST' },
        { label: 'GET', value: 'GET' },
        { label: 'PUT', value: 'PUT' },
      ],
      placeholder: 'POST',
    },
    {
      key: 'contentType',
      label: 'Content-Type',
      kind: 'text',
      showFor: ['generic'],
      placeholder: 'application/json',
    },
    {
      key: 'headers',
      label: '附加请求头',
      kind: 'json',
      rows: 3,
      showFor: ['generic'],
      placeholder: '{"Authorization":"Bearer xxx"}',
      tip: 'JSON 对象，鉴权、租户标识这类头；留空表示不加',
    },
    {
      key: 'bodyTemplate',
      label: '请求体模板',
      kind: 'textarea',
      rows: 3,
      showFor: ['generic'],
      placeholder: '留空即 {"mobile":"…","content":"…"}',
      tip: '变量：{{mobile}} {{content}} {{title}} {{eventCode}} {{sign}} {{templateId}} {{templateParam}}；未配置的变量保留原样',
    },
    {
      key: 'successField',
      label: '成功判定字段',
      kind: 'text',
      showFor: ['generic'],
      placeholder: 'code',
      tip: '响应里表示结果的字段，支持 data.status 这类点路径；留空表示只要请求成功即算成功',
    },
    {
      key: 'successValue',
      label: '成功判定值',
      kind: 'text',
      showFor: ['generic'],
      placeholder: '0',
      tip: '与响应字段做字符串比较（数字、布尔也会转成字符串）',
    },

    // 公共：模板变量与本地频控，所有平台通用；放在平台字段之后，先填鉴权模板再调限流
    {
      key: 'templateParam',
      label: '模板变量映射',
      kind: 'textarea',
      rows: 3,
      placeholder: '{"1":"{{content}}","2":"{{title}}"}',
      tip: 'JSON 对象：键是平台模板变量编号，值用消息变量；留空表示模板不带变量',
    },
    {
      key: 'timeoutMs',
      label: '超时（毫秒）',
      kind: 'number',
      min: 1000,
      max: 60000,
      placeholder: '5000',
    },
    {
      key: 'qps',
      label: '本地 QPS 上限',
      kind: 'number',
      min: 0,
      max: 1000,
      placeholder: '0（不限）',
      tip: '进程内令牌桶第一道缓冲；0 表示不限制，平台侧限流仍会由驱动判为限流重投',
    },
    {
      key: 'dailyPerMobile',
      label: '单号码日上限',
      kind: 'number',
      min: 0,
      max: 10000,
      placeholder: '0（不限）',
      tip: '避免误配置把同一号码刷爆；0 表示不限制',
    },
  ],
};

const EMAIL: ChannelOptionSchema = {
  type: 'email',
  label: 'email',
  desc: 'SMTP 直发邮件：支持 465 隐式 TLS、587/25 的 STARTTLS（服务端宣告时自动升级）',
  fields: [
    {
      key: 'smtpHost',
      label: 'SMTP 主机',
      kind: 'text',
      placeholder: 'mail.example.com',
      tip: '必填，首尾空格会自动去掉；留空时每次投递都会判失败',
    },
    {
      key: 'smtpPort',
      label: 'SMTP 端口',
      kind: 'number',
      min: 1,
      max: 65535,
      placeholder: '587',
      tip: '25/587：先明文 EHLO，服务器宣告 STARTTLS 后升级；465：连上就走隐式 TLS',
    },
    { key: 'username', label: '认证账号', kind: 'text', placeholder: 'notice@example.com' },
    { key: 'password', label: '认证密码', kind: 'secret', placeholder: '留空表示不需要认证' },
    {
      key: 'fromAddress',
      label: '发件地址',
      kind: 'text',
      placeholder: '留空取认证账号',
      tip: '信封 MAIL FROM 与头 From 都用它',
    },
    { key: 'fromName', label: '发件人显示名', kind: 'text', placeholder: '消息中心' },
    { key: 'contentType', label: '正文类型', kind: 'text', placeholder: 'text/plain', tip: '发 HTML 邮件填 text/html' },
    {
      key: 'subjectTemplate',
      label: '主题模板',
      kind: 'textarea',
      rows: 2,
      placeholder: '留空即消息标题',
      tip: '变量：{{title}} {{content}} {{eventCode}}；字符串变量写 {{var:json}} 才有引号',
    },
    {
      key: 'bodyTemplate',
      label: '正文模板',
      kind: 'textarea',
      rows: 4,
      placeholder: '留空即消息内容',
      tip: '可用 HTML；变量同上',
    },
    { key: 'timeoutMs', label: '超时（毫秒）', kind: 'number', min: 1000, max: 60000, placeholder: '10000' },
    {
      key: 'requireTls',
      label: '要求 TLS',
      kind: 'bool',
      placeholder: '否',
      tip: '打开＝必须加密（465 或 STARTTLS），服务器不支持就失败不降级；关闭＝兼容内网明文中继',
    },
  ],
};

/** 类型 → schema；未登记的类型返回 `undefined`（回退原始 JSON） */
export function channelOptionSchema(type: string | undefined): ChannelOptionSchema | undefined {
  switch (type) {
    case 'websocket':
      return WEBSOCKET;
    case 'nats':
      return NATS;
    case 'sms':
      return SMS;
    case 'email':
      return EMAIL;
    default:
      return undefined;
  }
}
