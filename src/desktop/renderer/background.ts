// A slow decode must not overwrite a later choice or a clear action.
export function backgroundLoader(apply:(url:string|null)=>void,failed:()=>void,
    decode=async(url:string)=>{const image=new Image();image.src=url;await image.decode()}){
    let revision=0
    return async(url:string|null)=>{
        const generation=++revision
        try{if(url) await decode(url)}
        catch{if(generation===revision) failed();return}
        if(generation===revision) apply(url)
    }
}
