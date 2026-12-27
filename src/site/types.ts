/** 站点词表和语法选项。键名使用站点提供的原始别名，值为内部规范名。 */
export interface ParserConfig {
  ext: string[];
  html: [string[], string[], string[]];
  namespaces: Record<number, string>;
  nsid: Record<string, number>;
  functionHook: string[];
  variable: string[];
  /** 不区分大小写的别名、区分大小写的别名、消息修饰符与替换修饰符。 */
  parserFunction: [Record<string, string>, Record<string, string>, string[], string[]];
  /** 依次为两组行为开关名称及其规范名映射。 */
  doubleUnderscore: [string[], string[], Record<string, string>, Record<string, string>];
  protocol: string;
  interwiki: string[];
  img: Record<string, string>;
  redirection: string[];
  variants: string[];
  excludes?: string[];
  /** 是否将规范标题的首字母转成大写，默认开启。 */
  capitalLinks?: boolean;
  /** 站点内容语言，影响标题的大小写转换，与界面文案无关。 */
  contentLanguage?: string;
  /** 启用相对页名的命名空间编号。省略时沿用所有页面都支持 /子页 的约定。 */
  subpageNamespaces?: number[];
  /** 可并入内链标签的连续后缀字符集合，按 Unicode 码点匹配。缺省不吸收后缀。 */
  linkTrail?: string;
  /** 可随站点配置传递的元数据，页面地址与站点数据解析由宿主负责。 */
  articlePath?: string;
  server?: string;
  readonly conversionTable?: [string, string][];
  readonly redirects?: [string, string][];
}
