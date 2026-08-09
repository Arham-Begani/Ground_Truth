```sql
-- models/marts/returned_refunded_orders.sql

with orders as (

    select
        order_id,
        order_total,
        order_status,
        created_at
    from {{ ref('stg_orders') }}

),

refunds as (

    select
        order_id,
        refund_amount,
        refund_reason,
        refunded_at
    from {{ ref('stg_refunds') }}

),

returns as (

    select
        order_id,
        return_reason,
        returned_at
    from {{ ref('stg_returns') }}

),

returned_or_refunded as (

    select
        orders.order_id,
        orders.order_total,
        coalesce(refunds.refunded_at, returns.returned_at) as returned_or_refunded_at,
        case
            when refunds.order_id is not null then 'refunded'
            when returns.order_id is not null then 'returned'
        end as return_type,
        refunds.refund_amount,
        refunds.refund_reason,
        returns.return_reason
    from orders
    left join refunds
        on orders.order_id = refunds.order_id
    left join returns
        on orders.order_id = returns.order_id
    where refunds.order_id is not null
       or returns.order_id is not null

)

select
    order_id,
    order_total,
    return_type,
    returned_or_refunded_at,
    refund_amount,
    refund_reason,
    return_reason
from returned_or_refunded
order by returned_or_refunded_at desc
```

This assumes `stg_orders`, `stg_refunds`, and `stg_returns` staging models exist (or could be adjusted to `raw.orders`, `raw.refunds`, `raw.returns` source tables). The model unions the two "unreturned event" paths via a left join + filter rather than a hard union, since an order could theoretically have both a return and a refund record — adjust the join logic if your schema guarantees one-to-one.
