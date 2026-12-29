/** 常用数据结构与算法工具（O(n) 扁平数组建树、括号匹配校验）。 */




export  type FlatNode = {
     id :string ;
     parentId : string | null ;
     name : string ;
};

export type TreeNode = FlatNode & {
      children : TreeNode[]
}



export  function buildTree(items : readonly FlatNode[]) : TreeNode[] {
     const nodeMap = new Map<string, {id : string , parentId : string | null ,name:string , children : Array<Record<string,unknown>>}>() ;
     const roots : TreeNode[] = [] ;
     for(const item of items ){
         nodeMap.set(item.id,{...item,children:[]});
     }

     for(const item of items){
        const node = nodeMap.get(item.id) as TreeNode ;
        if(node.parentId !== null && nodeMap.has(node.parentId)){
            nodeMap.get(node.parentId)!.children.push(node);
        } else {
            roots.push(node) ;
        }
     }

     return roots ;
}

export function isValidBrackets(input : string ) : boolean {
       
       const  pairs : Record<string , string >= {'(': ')','[':']','{':'}'};
       const strs = ['(', ')', '[', ']', '{', '}'] ;
       const stack = [] ;

       for(const ch of input){
          if(!strs.includes(ch)){
            return false ;
          }

          if(ch in pairs){
             stack.push(pairs[ch]!);
          }else if(ch !==  stack.pop()){
             return false ;
          }
       }

       return  !stack.length;
       
} 