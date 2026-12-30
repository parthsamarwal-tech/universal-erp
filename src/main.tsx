import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./style.css";

class AppErrorBoundary extends React.Component<{children:React.ReactNode},{error:Error|null}> {
  state={error:null as Error|null};
  static getDerivedStateFromError(error:Error){return {error};}
  componentDidCatch(error:Error,info:React.ErrorInfo){console.error("Universal ERP dashboard render error",error,info);}
  render(){
    if(this.state.error)return <main style={{maxWidth:760,margin:"48px auto",padding:24,fontFamily:"Arial,sans-serif"}}>
      <h1>Universal ERP could not load this screen</h1>
      <p>A dashboard component encountered an unexpected error. Your login session is still available.</p>
      <pre style={{whiteSpace:"pre-wrap",background:"#f3f4f6",padding:16,borderRadius:8}}>{this.state.error.message}</pre>
      <button onClick={()=>this.setState({error:null})}>Try loading again</button>
      <button style={{marginLeft:8}} onClick={()=>window.location.reload()}>Reload ERP</button>
    </main>;
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><AppErrorBoundary><App /></AppErrorBoundary></React.StrictMode>
);
