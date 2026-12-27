from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request, Response


def crm_gateway(origin: str, secret: str):
    if not secret:
        raise RuntimeError('TRIPBUILD_CRM_SECRET is required with TRIPBUILD_CRM_URL')
    router = APIRouter(prefix='/api/v1/tour-chat')

    async def forward(request: Request, suffix: str):
        body = bytearray()
        if request.method == 'POST':
            async for chunk in request.stream():
                if len(body) + len(chunk) > 160_000:
                    raise HTTPException(413, 'Переписка слишком большая.')
                body.extend(chunk)
        try:
            async with httpx.AsyncClient(timeout=55, follow_redirects=False) as client:
                result = await client.request(request.method, origin.rstrip('/') + router.prefix + suffix,
                                              headers={'X-CRM-Secret': secret, 'Content-Type': 'application/json'},
                                              content=bytes(body))
        except httpx.TimeoutException:
            raise HTTPException(504, 'CRM не ответила вовремя.') from None
        except httpx.HTTPError:
            raise HTTPException(503, 'CRM временно недоступна.') from None
        if result.status_code >= 500 or result.status_code in (401, 403):
            raise HTTPException(503, 'CRM временно недоступна.')
        headers = {'Retry-After': result.headers['Retry-After']} if 'Retry-After' in result.headers else {}
        return Response(result.content, result.status_code, headers=headers, media_type='application/json')

    @router.get('/config')
    async def config(request: Request):
        return await forward(request, '/config')

    @router.post('')
    async def chat(request: Request):
        return await forward(request, '')

    @router.get('/{request_id}/thread')
    @router.post('/{request_id}/thread')
    async def thread(request_id: UUID, request: Request):
        return await forward(request, f'/{request_id}/thread')

    return router
